package store

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"
)

const (
	SourceManual            = "manual"
	manualBrandBase  int64 = 1_000_000
	manualDeviceBase int64 = 1_000_000_000 // cabe en int32
)

var (
	ErrBrandNotFound = errors.New("brand not found")
	ErrDuplicate     = errors.New("duplicate")
	ErrNotFound      = errors.New("not found")
)

var Categories = map[string]bool{
	"phone": true, "tablet": true, "laptop": true,
	"smartwatch": true, "desktop": true, "other": true,
}

// Fuentes que se exponen en sync_models / sync_technical_models.
var allSources = bson.M{"$in": bson.A{SourceGSMArena, SourceManual}}

var nonSlug = regexp.MustCompile(`[^a-z0-9]+`)

func slug(s string) string {
	return strings.Trim(nonSlug.ReplaceAllString(strings.ToLower(s), "-"), "-")
}

func Slug(s string) string { return slug(s) }

// Mismo formato que groups de GSMArena.
type SpecItem struct {
	SpecID string `bson:"spec_id,omitempty" json:"specId,omitempty"`
	Key    string `bson:"key"               json:"key"`
	Value  string `bson:"value"             json:"value"`
}
type SpecGroup struct {
	Category string     `bson:"category" json:"category"`
	Items    []SpecItem `bson:"items"    json:"items"`
}

func fullName(brand, name string) string {
	if strings.HasPrefix(strings.ToLower(name), strings.ToLower(brand)) {
		return name
	}
	return brand + " " + name
}

func (s *Store) EnsureManualIndexes(ctx context.Context) error {
	uniq := options.Index().SetUnique(true)
	// Si ya tienes el índice (source, source_id) en devices, quita esa línea.
	if _, err := s.db.Collection("devices").Indexes().CreateMany(ctx, []mongo.IndexModel{
		{Keys: bson.D{{Key: "source", Value: 1}, {Key: "source_id", Value: 1}}, Options: uniq},
		{Keys: bson.D{{Key: "brand.id", Value: 1}}},
	}); err != nil {
		return err
	}
	_, err := s.db.Collection("brands").Indexes().CreateOne(ctx, mongo.IndexModel{
		Keys:    bson.D{{Key: "source", Value: 1}, {Key: "source_id", Value: 1}},
		Options: uniq,
	})
	return err
}

// nextSeq es un contador atómico por nombre.
func (s *Store) nextSeq(ctx context.Context, name string) (int64, error) {
	var out struct {
		Seq int64 `bson:"seq"`
	}
	err := s.db.Collection("counters").FindOneAndUpdate(ctx,
		bson.M{"_id": name},
		bson.M{"$inc": bson.M{"seq": 1}},
		options.FindOneAndUpdate().SetUpsert(true).SetReturnDocument(options.After),
	).Decode(&out)
	return out.Seq, err
}

// ── Marcas ───────────────────────────────────────────────────────────

func (s *Store) findBrandByName(ctx context.Context, name string) (*ModelBrand, error) {
	ci := options.FindOne().SetCollation(&options.Collation{Locale: "en", Strength: 2})

	var mb ModelBrand
	err := s.db.Collection("brands").FindOne(ctx, bson.M{"source": SourceManual, "name": name}, ci).Decode(&mb)
	if err == nil {
		return &mb, nil
	}
	if !errors.Is(err, mongo.ErrNoDocuments) {
		return nil, err
	}
	var d struct {
		Brand ModelBrand `bson:"brand"`
	}
	err = s.db.Collection("devices").FindOne(ctx, bson.M{"brand.name": name},
		ci.SetProjection(bson.M{"brand": 1})).Decode(&d)
	if err == nil {
		return &d.Brand, nil
	}
	if errors.Is(err, mongo.ErrNoDocuments) {
		return nil, nil
	}
	return nil, err
}

// CreateManualBrand es idempotente: si ya existe (GSMArena o manual) la devuelve.
func (s *Store) CreateManualBrand(ctx context.Context, name string) (brand ModelBrand, created bool, err error) {
	if b, err := s.findBrandByName(ctx, name); err != nil {
		return ModelBrand{}, false, err
	} else if b != nil {
		return *b, false, nil
	}

	seq, err := s.nextSeq(ctx, "manual_brand")
	if err != nil {
		return ModelBrand{}, false, err
	}
	brand = ModelBrand{ID: manualBrandBase + seq, SourceID: "manual-" + slug(name), Name: name}
	_, err = s.db.Collection("brands").InsertOne(ctx, bson.M{
		"source": SourceManual, "id": brand.ID, "source_id": brand.SourceID,
		"name": brand.Name, "created_at": time.Now().UTC(),
	})
	if mongo.IsDuplicateKeyError(err) { // carrera: otro request la creó
		b, ferr := s.findBrandByName(ctx, name)
		if ferr != nil || b == nil {
			return ModelBrand{}, false, errors.Join(ErrDuplicate, ferr)
		}
		return *b, false, nil
	}
	return brand, err == nil, err
}

// ResolveBrand busca una marca por id (manual o de GSMArena).
func (s *Store) ResolveBrand(ctx context.Context, id int64) (*ModelBrand, error) {
	var mb ModelBrand
	err := s.db.Collection("brands").FindOne(ctx, bson.M{"source": SourceManual, "id": id}).Decode(&mb)
	if err == nil {
		return &mb, nil
	}
	if !errors.Is(err, mongo.ErrNoDocuments) {
		return nil, err
	}
	var d struct {
		Brand ModelBrand `bson:"brand"`
	}
	err = s.db.Collection("devices").FindOne(ctx, bson.M{"brand.id": id},
		options.FindOne().SetProjection(bson.M{"brand": 1})).Decode(&d)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return nil, ErrBrandNotFound
	}
	if err != nil {
		return nil, err
	}
	return &d.Brand, nil
}

// ── Modelos ──────────────────────────────────────────────────────────

type NewManualModel struct {
	Brand           ModelBrand
	Name            string
	Category        string
	Description     string
	ImgURL          string
	CreatedBy       string
	TechnicalModels []string
	Groups          []SpecGroup
	Highlights      map[string]string
}

func (s *Store) CreateManualModel(ctx context.Context, in NewManualModel) (sourceID string, numericID int64, err error) {
	seq, err := s.nextSeq(ctx, "manual_device")
	if err != nil {
		return "", 0, err
	}
	numericID = manualDeviceBase + seq
	sourceID = "manual-" + slug(in.Brand.Name) + "-" + slug(in.Name)
	now := time.Now().UTC()

	if in.Groups == nil {
		in.Groups = []SpecGroup{}
	}
	if in.Highlights == nil {
		in.Highlights = map[string]string{}
	}
	if in.TechnicalModels == nil {
		in.TechnicalModels = []string{}
	}

	_, err = s.db.Collection("devices").InsertOne(ctx, bson.M{
		"source": SourceManual, "source_id": sourceID, "numeric_id": numericID,
		"brand":       bson.M{"id": in.Brand.ID, "source_id": in.Brand.SourceID, "name": in.Brand.Name},
		"name":        in.Name,
		"full_name":   fullName(in.Brand.Name, in.Name),
		"category":    in.Category,
		"description": in.Description,
		"img_url":     in.ImgURL,
		"path":        "",
		"groups":      in.Groups, "highlights": in.Highlights,
		"technical_models": in.TechnicalModels,
		"created_by":       in.CreatedBy,
		"created_at":       now, "updated_at": now,
		"specs_scraped_at": now, // para que el sync incremental (since) lo vea
	})
	if mongo.IsDuplicateKeyError(err) {
		return "", 0, ErrDuplicate
	}
	return sourceID, numericID, err
}

type ManualModelDoc struct {
	ModelRow        `bson:",inline"`
	TechnicalModels []string `bson:"technical_models"`
}

type ManualModelPatch struct {
	Name, Description, ImgURL, Category *string
	TechnicalModels                     *[]string
	Groups                              *[]SpecGroup
	Highlights                          *map[string]string
}

// UpdateManualModel solo edita modelos manuales; source_id/numeric_id no cambian.
func (s *Store) UpdateManualModel(ctx context.Context, sourceID string, p ManualModelPatch) (*ManualModelDoc, error) {
	coll := s.db.Collection("devices")
	filter := bson.M{"source": SourceManual, "source_id": sourceID}

	var cur ManualModelDoc
	if err := coll.FindOne(ctx, filter).Decode(&cur); err != nil {
		if errors.Is(err, mongo.ErrNoDocuments) {
			return nil, ErrNotFound
		}
		return nil, err
	}

	now := time.Now().UTC()
	set := bson.M{"updated_at": now, "specs_scraped_at": now}
	if p.Name != nil {
		set["name"] = *p.Name
		set["full_name"] = fullName(cur.Brand.Name, *p.Name)
	}
	if p.Description != nil {
		set["description"] = *p.Description
	}
	if p.ImgURL != nil {
		set["img_url"] = *p.ImgURL
	}
	if p.Category != nil {
		set["category"] = *p.Category
	}
	if p.TechnicalModels != nil {
		set["technical_models"] = *p.TechnicalModels
	}
	if p.Groups != nil {
		set["groups"] = *p.Groups
	}
	if p.Highlights != nil {
		set["highlights"] = *p.Highlights
	}

	var out ManualModelDoc
	err := coll.FindOneAndUpdate(ctx, filter, bson.M{"$set": set},
		options.FindOneAndUpdate().SetReturnDocument(options.After)).Decode(&out)
	if err != nil {
		return nil, err
	}
	return &out, nil
}