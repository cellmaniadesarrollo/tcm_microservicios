import { MailType } from '../types/mail.types';
import { birthdayMail, BirthdayPayload } from './birthday/birthday.mail';
import { customerAuthorizationMail, CustomerAuthorizationPayload } from './customer-authorization/customer-authorization.mail';
import { invoiceAuthorizedMail, InvoiceAuthorizedPayload } from './invoice-authorized/invoice-authorized.mail';
import { creditNoteAuthorizedMail, CreditNoteAuthorizedPayload } from './credit-note-authorized/credit-note-authorized.mail';
import { referralWelcomeMail, ReferralWelcomePayload } from './referrals-welcome/referral-welcome.mail';

export interface MailPayloads {
    BIRTHDAY: BirthdayPayload;
    CUSTOMER_AUTHORIZATION: CustomerAuthorizationPayload;
    INVOICE_AUTHORIZED: InvoiceAuthorizedPayload;
    CREDIT_NOTE_AUTHORIZED: CreditNoteAuthorizedPayload;
    REFERRAL_WELCOME: ReferralWelcomePayload;
}

export type MailTypeKey = keyof MailPayloads;

export const MAIL_TYPES: { [K in MailTypeKey]: MailType<MailPayloads[K]> } = {
    BIRTHDAY: birthdayMail,
    CUSTOMER_AUTHORIZATION: customerAuthorizationMail,
    INVOICE_AUTHORIZED: invoiceAuthorizedMail,
    CREDIT_NOTE_AUTHORIZED: creditNoteAuthorizedMail,
    REFERRAL_WELCOME: referralWelcomeMail,
};