package messaging

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/tu-org/tcm-scraper/internal/events"
	"github.com/tu-org/tcm-scraper/internal/store"
)

// El gateway mapea el prefijo a una excepción HTTP.
type apiError struct{ Code, Msg string }

func (e *apiError) Error() string { return e.Code + ": " + e.Msg }
func badReq(f string, a ...any) error { return &apiError{"validation", fmt.Sprintf(f, a...)} }

type userCtx struct {
	UserID    string `json:"userId"`
	CompanyID string `json:"companyId"`
}

func verify(token, secret string) error {
	if secret == "" || subtle.ConstantTimeCompare([]byte(token), []byte(secret)) != 1 {
		return errors.New("unauthorized")
	}
	return nil
}

func cleanList(in []string, max int) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(in))
	for _, v := range in {
		v = strings.TrimSpace(v)
		if v != "" && !seen[v] && len(out) < max {
			seen[v] = true
			out = append(out, v)
		}
	}
	return out
}

func validateGroups(gs []store.SpecGroup) error {
	if len(gs) > 30 {
		return badReq("máximo 30 grupos de especificaciones")
	}
	for i := range gs {
		gs[i].Category = strings.TrimSpace(gs[i].Category)
		if gs[i].Category == "" || len(gs[i].Items) > 60 {
			return badReq("grupo %d inválido", i)
		}
		for j := range gs[i].Items {
			it := &gs[i].Items[j]
			it.Key, it.Value = strings.TrimSpace(it.Key), strings.TrimSpace(it.Value)
			if it.Key == "" || len(it.Key) > 80 || len(it.Value) > 500 {
				return badReq("item %d.%d inválido", i, j)
			}
		}
	}
	return nil
}

func validName(s, label string) (string, error) {
	s = strings.TrimSpace(s)
	if len(s) < 2 || len(s) > 120 || store.Slug(s) == "" {
		return "", badReq("%s inválido (2-120 caracteres, con letras o números)", label)
	}
	return s, nil
}

// ── create_manual_brand ──────────────────────────────────────────────

func CreateManualBrandHandler(st *store.Store, secret string) Handler {
	return func(ctx context.Context, data json.RawMessage) (any, error) {
		var req struct {
			InternalToken string `json:"internalToken"`
			Dto           struct {
				Name string `json:"name"`
			} `json:"dto"`
		}
		if err := json.Unmarshal(data, &req); err != nil {
			return nil, errors.New("bad payload")
		}
		if err := verify(req.InternalToken, secret); err != nil {
			return nil, err
		}
		name, err := validName(req.Dto.Name, "nombre de marca")
		if err != nil {
			return nil, err
		}
		b, created, err := st.CreateManualBrand(ctx, name)
		if err != nil {
			return nil, err
		}
		return map[string]any{"brand": b, "created": created}, nil
	}
}

// ── create_manual_model ──────────────────────────────────────────────

type modelDTO struct {
	BrandID         int64              `json:"brandId"`
	Name            string             `json:"name"`
	Category        string             `json:"category"`
	Description     string             `json:"description"`
	ImgURL          string             `json:"imgUrl"`
	TechnicalModels []string           `json:"technicalModels"`
	Groups          []store.SpecGroup  `json:"groups"`
	Highlights      map[string]string  `json:"highlights"`
}

func CreateManualModelHandler(st *store.Store, pub *events.Publisher, secret string) Handler {
	return func(ctx context.Context, data json.RawMessage) (any, error) {
		var req struct {
			InternalToken string   `json:"internalToken"`
			Dto           modelDTO `json:"dto"`
			User          userCtx  `json:"user"`
		}
		if err := json.Unmarshal(data, &req); err != nil {
			return nil, errors.New("bad payload")
		}
		if err := verify(req.InternalToken, secret); err != nil {
			return nil, err
		}
		d := req.Dto
		name, err := validName(d.Name, "nombre de modelo")
		if err != nil {
			return nil, err
		}
		if !store.Categories[d.Category] {
			return nil, badReq("category inválida")
		}
		if err := validateGroups(d.Groups); err != nil {
			return nil, err
		}

		brand, err := st.ResolveBrand(ctx, d.BrandID)
		if errors.Is(err, store.ErrBrandNotFound) {
			return nil, &apiError{"not_found", "la marca no existe"}
		}
		if err != nil {
			return nil, err
		}

		tech := cleanList(d.TechnicalModels, 50)
		sourceID, numericID, err := st.CreateManualModel(ctx, store.NewManualModel{
			Brand: *brand, Name: name, Category: d.Category,
			Description: strings.TrimSpace(d.Description), ImgURL: strings.TrimSpace(d.ImgURL),
			CreatedBy: req.User.UserID, TechnicalModels: tech,
			Groups: d.Groups, Highlights: d.Highlights,
		})
		if errors.Is(err, store.ErrDuplicate) {
			return nil, &apiError{"conflict", "ya existe ese modelo para esa marca"}
		}
		if err != nil {
			return nil, err
		}

		ev := events.ModelCreated{
			NumericID: numericID, SourceID: sourceID, Source: store.SourceManual,
			Category: d.Category, Name: name, ImgURL: d.ImgURL, Description: d.Description,
			TechnicalModels: tech,
			Brand:           events.BrandPayload{ID: brand.ID, SourceID: brand.SourceID, Name: brand.Name},
		}
		pub.Publish(ctx, events.TopicModelCreated, sourceID, "MODEL_CREATED", ev)
		if len(tech) > 0 {
			pub.Publish(ctx, events.TopicModelTechnicalUp, sourceID, "MODEL_TECHNICAL_UPDATED",
				events.ModelTechnical{SourceID: sourceID, TechnicalModels: tech})
		}
		return map[string]any{"sourceId": sourceID, "numericId": numericID, "brand": brand}, nil
	}
}

// ── update_manual_model ──────────────────────────────────────────────

func UpdateManualModelHandler(st *store.Store, pub *events.Publisher, secret string) Handler {
	return func(ctx context.Context, data json.RawMessage) (any, error) {
		var req struct {
			InternalToken string `json:"internalToken"`
			SourceID      string `json:"sourceId"`
			Dto           struct {
				Name            *string             `json:"name"`
				Category        *string             `json:"category"`
				Description     *string             `json:"description"`
				ImgURL          *string             `json:"imgUrl"`
				TechnicalModels *[]string           `json:"technicalModels"`
				Groups          *[]store.SpecGroup  `json:"groups"`
				Highlights      *map[string]string  `json:"highlights"`
			} `json:"dto"`
		}
		if err := json.Unmarshal(data, &req); err != nil {
			return nil, errors.New("bad payload")
		}
		if err := verify(req.InternalToken, secret); err != nil {
			return nil, err
		}
		d := req.Dto
		if d.Name != nil {
			n, err := validName(*d.Name, "nombre de modelo")
			if err != nil {
				return nil, err
			}
			d.Name = &n
		}
		if d.Category != nil && !store.Categories[*d.Category] {
			return nil, badReq("category inválida")
		}
		if d.Groups != nil {
			if err := validateGroups(*d.Groups); err != nil {
				return nil, err
			}
		}
		if d.TechnicalModels != nil {
			c := cleanList(*d.TechnicalModels, 50)
			d.TechnicalModels = &c
		}

		doc, err := st.UpdateManualModel(ctx, req.SourceID, store.ManualModelPatch{
			Name: d.Name, Category: d.Category, Description: d.Description, ImgURL: d.ImgURL,
			TechnicalModels: d.TechnicalModels, Groups: d.Groups, Highlights: d.Highlights,
		})
		if errors.Is(err, store.ErrNotFound) {
			return nil, &apiError{"not_found", "modelo manual no encontrado"}
		}
		if err != nil {
			return nil, err
		}

		pub.Publish(ctx, events.TopicModelUpdated, doc.SourceID, "MODEL_UPDATED", events.ModelUpdated{
			NumericID: doc.NumericID, SourceID: doc.SourceID, Source: store.SourceManual,
			Category: doc.Category, Name: doc.Name, ImgURL: doc.ImgURL, Description: doc.Description,
			TechnicalModels: doc.TechnicalModels,
			Brand:           events.BrandPayload{ID: doc.Brand.ID, SourceID: doc.Brand.SourceID, Name: doc.Brand.Name},
		})
		if d.TechnicalModels != nil && len(doc.TechnicalModels) > 0 {
			pub.Publish(ctx, events.TopicModelTechnicalUp, doc.SourceID, "MODEL_TECHNICAL_UPDATED",
				events.ModelTechnical{SourceID: doc.SourceID, TechnicalModels: doc.TechnicalModels})
		}
		return map[string]any{"sourceId": doc.SourceID, "numericId": doc.NumericID}, nil
	}
}