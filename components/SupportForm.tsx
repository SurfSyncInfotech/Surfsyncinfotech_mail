"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { buttonClass } from "@/components/chrome";
import { ENQUIRY_TYPES, type EnquiryType } from "@/lib/support-types";

type Errors = Partial<Record<"fullName" | "email" | "phone" | "enquiryType" | "subject" | "message", string>>;

const inputClass =
  "mt-1.5 h-11 w-full rounded-lg border bg-paper px-3 text-[15px] text-ink outline-none placeholder:text-faint focus:border-blue";

function borderFor(error?: string) {
  return error ? "border-[#b91c1c]" : "border-line";
}

function Label({ htmlFor, children, optional }: { htmlFor: string; children: ReactNode; optional?: boolean }) {
  return (
    <label htmlFor={htmlFor} className="text-[13px] font-semibold text-ink">
      {children}
      {optional ? <span className="ml-1 font-normal text-faint">(optional)</span> : null}
    </label>
  );
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <span id={id} className="mt-1.5 block text-[12px] font-medium text-[#b91c1c]">
      {message}
    </span>
  );
}

export function SupportForm() {
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [phone, setPhone] = useState("");
  const [enquiryType, setEnquiryType] = useState<EnquiryType>("sales");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [website, setWebsite] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState("");
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState<{ reference: string } | null>(null);

  function check(): Errors {
    const next: Errors = {};
    if (fullName.trim().length < 2) next.fullName = "Enter your full name.";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) next.email = "Enter an email address we can reply to.";
    if (phone.trim() && !/^\+?[0-9][0-9 -]{6,18}[0-9]$/.test(phone.trim())) next.phone = "Enter a valid phone number, or leave it empty.";
    if (subject.trim().length < 3) next.subject = "Add a short subject.";
    if (message.trim().length < 10) next.message = "Tell us a little more (at least 10 characters).";
    if (message.length > 5000) next.message = "Keep the message under 5000 characters.";
    return next;
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError("");
    const found = check();
    setErrors(found);
    if (Object.keys(found).length > 0) {
      const first = Object.keys(found)[0];
      document.getElementById(`support-${first}`)?.focus();
      return;
    }
    setPending(true);
    try {
      const response = await fetch("/api/support", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fullName, email, companyName, phone, enquiryType, subject, message, website }),
      });
      const body = (await response.json().catch(() => null)) as {
        success?: boolean;
        message?: string;
        reference?: string;
        errors?: Errors;
      } | null;
      if (response.ok && body?.success) {
        setSent({ reference: body.reference ?? "" });
        return;
      }
      if (body?.errors) setErrors(body.errors);
      setFormError(body?.message || "Your message could not be sent. Please try again.");
    } catch {
      setFormError("Your message could not be sent. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  function reset() {
    setSubject("");
    setMessage("");
    setErrors({});
    setFormError("");
    setSent(null);
  }

  if (sent) {
    return (
      <section className="rounded-2xl border border-line bg-paper p-6 sm:p-8" aria-live="polite">
        <span className="grid size-12 place-items-center rounded-full bg-blue text-white" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 22 22" fill="none">
            <circle cx="11" cy="11" r="9.25" stroke="currentColor" strokeWidth="1.5" />
            <path d="M6.5 11.2 9.4 14.1 15.5 8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
        <h2 className="mt-5 text-[1.4rem] font-bold tracking-[-0.03em] text-ink">Thank you. We have your message.</h2>
        <p className="mt-3 max-w-[52ch] text-[15px] leading-relaxed text-body">
          We will reply to <span className="font-semibold text-ink">{email.trim().toLowerCase()}</span>. Keep the reference below if you write to
          us again about the same thing.
        </p>
        {sent.reference ? (
          <p className="mt-5 text-[14px] text-faint">
            Reference <span className="font-semibold text-ink">{sent.reference}</span>
          </p>
        ) : null}
        <button type="button" onClick={reset} className={`${buttonClass.secondary} mt-6`}>
          Send another message
        </button>
      </section>
    );
  }

  return (
    <form onSubmit={onSubmit} noValidate className="rounded-2xl border border-line bg-paper p-5 sm:p-7">
      <h2 className="text-[1.25rem] font-bold tracking-[-0.02em] text-ink">Send an enquiry</h2>
      <p className="mt-1 text-[14px] leading-relaxed text-body">Fields marked as required help us route your message correctly.</p>

      <div className="mt-5 grid gap-4 border-t border-line pt-6 sm:grid-cols-2">
        <div>
          <Label htmlFor="support-fullName">Full name</Label>
          <input
            id="support-fullName"
            value={fullName}
            onChange={(event) => setFullName(event.target.value)}
            autoComplete="name"
            placeholder="Ananya Kapoor"
            required
            aria-invalid={Boolean(errors.fullName)}
            aria-describedby={errors.fullName ? "support-fullName-error" : undefined}
            className={`${inputClass} ${borderFor(errors.fullName)}`}
          />
          <FieldError id="support-fullName-error" message={errors.fullName} />
        </div>
        <div>
          <Label htmlFor="support-email">Business email</Label>
          <input
            id="support-email"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="email"
            placeholder="ananya@yourcompany.com"
            required
            aria-invalid={Boolean(errors.email)}
            aria-describedby="support-email-hint"
            className={`${inputClass} ${borderFor(errors.email)}`}
          />
          {errors.email ? (
            <FieldError id="support-email-hint" message={errors.email} />
          ) : (
            <span id="support-email-hint" className="mt-1.5 block text-[12px] leading-relaxed text-faint">
              We will reply to this address.
            </span>
          )}
        </div>
        <div>
          <Label htmlFor="support-companyName" optional>
            Company name
          </Label>
          <input
            id="support-companyName"
            value={companyName}
            onChange={(event) => setCompanyName(event.target.value)}
            autoComplete="organization"
            placeholder="Northwind Logistics"
            className={`${inputClass} border-line`}
          />
        </div>
        <div>
          <Label htmlFor="support-phone" optional>
            Phone number
          </Label>
          <input
            id="support-phone"
            type="tel"
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            autoComplete="tel"
            placeholder="+91 98765 43210"
            aria-invalid={Boolean(errors.phone)}
            aria-describedby={errors.phone ? "support-phone-error" : undefined}
            className={`${inputClass} ${borderFor(errors.phone)}`}
          />
          <FieldError id="support-phone-error" message={errors.phone} />
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="support-enquiryType">Enquiry type</Label>
          <div className="relative">
            <select
              id="support-enquiryType"
              value={enquiryType}
              onChange={(event) => setEnquiryType(event.target.value as EnquiryType)}
              className={`${inputClass} ${borderFor(errors.enquiryType)} appearance-none pr-10`}
            >
              {ENQUIRY_TYPES.map((type) => (
                <option key={type.value} value={type.value}>
                  {type.label}
                </option>
              ))}
            </select>
            <svg
              className="pointer-events-none absolute right-3.5 top-[calc(50%+3px)] -translate-y-1/2 text-body"
              width="14"
              height="14"
              viewBox="0 0 14 14"
              fill="none"
              aria-hidden="true"
            >
              <path d="m3.5 5.5 3.5 3.5 3.5-3.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <FieldError id="support-enquiryType-error" message={errors.enquiryType} />
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="support-subject">Subject</Label>
          <input
            id="support-subject"
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
            placeholder="Moving 25 mailboxes to our own domain"
            maxLength={200}
            required
            aria-invalid={Boolean(errors.subject)}
            aria-describedby={errors.subject ? "support-subject-error" : undefined}
            className={`${inputClass} ${borderFor(errors.subject)}`}
          />
          <FieldError id="support-subject-error" message={errors.subject} />
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="support-message">Message</Label>
          <textarea
            id="support-message"
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            placeholder="Tell us about your team, your domain and what you need help with."
            rows={5}
            maxLength={5000}
            required
            aria-invalid={Boolean(errors.message)}
            aria-describedby="support-message-hint"
            className={`mt-1.5 min-h-[120px] w-full resize-y rounded-lg border bg-paper px-3 py-2.5 text-[15px] leading-relaxed text-ink outline-none placeholder:text-faint focus:border-blue ${borderFor(errors.message)}`}
          />
          {errors.message ? (
            <FieldError id="support-message-hint" message={errors.message} />
          ) : (
            <span id="support-message-hint" className="mt-1.5 block text-[12px] leading-relaxed text-faint">
              Please do not include passwords or sensitive mailbox contents.
            </span>
          )}
        </div>
        {/* Left empty by people. Hidden from view and from screen readers. */}
        <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
          <label htmlFor="support-website">Website</label>
          <input id="support-website" tabIndex={-1} autoComplete="off" value={website} onChange={(event) => setWebsite(event.target.value)} />
        </div>
      </div>

      {formError ? (
        <p role="alert" className="mt-5 text-[14px] font-medium text-[#b91c1c]">
          {formError}
        </p>
      ) : null}
      <div className="mt-6 flex flex-wrap items-center gap-4">
        <button
          type="submit"
          disabled={pending}
          className="inline-flex h-12 items-center justify-center rounded-lg bg-blue px-5 text-[15px] font-semibold text-white transition-colors hover:bg-blue-hover disabled:opacity-60"
        >
          {pending ? "Sending" : "Send enquiry"}
        </button>
        <p className="text-[13px] text-faint">We reply by email.</p>
      </div>
    </form>
  );
}
