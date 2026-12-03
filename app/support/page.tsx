import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import { ButtonLink, Container, PageIntro } from "@/components/chrome";
import { SupportForm } from "@/components/SupportForm";
import { readPlatformSettings } from "@/lib/admin-panel";
import { formatPrice } from "@/lib/format";
import { getPublicPlans } from "@/lib/public-plans";

export const metadata: Metadata = {
  title: "Support",
  description: "Contact the SurfSync Mail team about plans, setup, DNS, billing, or your mailboxes.",
};

// Edit these two lines to change what the side cards promise.
const REPLY_TIME = "Replies by email, usually within one business day.";
const SUPPORT_SCOPE = "DNS records, mailboxes, webmail, sign-in, and anything that stopped working.";

/** Lowest monthly price among the plans currently on sale. */
async function CheapestPlan() {
  const plans = await getPublicPlans();
  return plans.length ? <>Plans from {formatPrice(Math.min(...plans.map((plan) => plan.priceMonthlyInr)))} a month, plus GST.</> : <>See our plans.</>;
}

function Icon({ children, dark }: { children: ReactNode; dark?: boolean }) {
  return (
    <span
      className={`grid size-10 shrink-0 place-items-center rounded-lg ${dark ? "bg-white/10 text-[#7EB6FF]" : "bg-pill text-blue"}`}
      aria-hidden="true"
    >
      {children}
    </span>
  );
}

const glyph = { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

function MailGlyph() {
  return (
    <svg {...glyph}>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m4 7 8 6 8-6" />
    </svg>
  );
}
function RupeeGlyph() {
  return (
    <svg {...glyph}>
      <path d="M7 5h10M7 9h10M9 5c4 0 5 2 5 4s-1.5 4-5 4H7l7 6" />
    </svg>
  );
}
function ClockGlyph() {
  return (
    <svg {...glyph}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </svg>
  );
}
function BriefcaseGlyph() {
  return (
    <svg {...glyph}>
      <rect x="3.5" y="7.5" width="17" height="12" rx="2" />
      <path d="M9 7.5V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v1.5M3.5 12.5h17" />
    </svg>
  );
}
function LifebuoyGlyph() {
  return (
    <svg {...glyph}>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="3.5" />
      <path d="m6 6 3.5 3.5M14.5 14.5 18 18M18 6l-3.5 3.5M9.5 14.5 6 18" />
    </svg>
  );
}
function DomainGlyph() {
  return (
    <svg {...glyph}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.5 2.6 3.5 5.4 3.5 8.5s-1 5.9-3.5 8.5c-2.5-2.6-3.5-5.4-3.5-8.5s1-5.9 3.5-8.5Z" />
    </svg>
  );
}
function BookGlyph() {
  return (
    <svg {...glyph}>
      <path d="M5 4.5h9.5a3 3 0 0 1 3 3v12H8a3 3 0 0 1-3-3v-12Z" />
      <path d="M5 16.5a3 3 0 0 1 3-3h9.5" />
    </svg>
  );
}

function Row({ icon, children, dark }: { icon: ReactNode; children: ReactNode; dark?: boolean }) {
  return (
    <li className={`flex items-start gap-3 py-3 text-[14px] leading-relaxed ${dark ? "text-white/85" : "text-body"}`}>
      <span className={`mt-0.5 shrink-0 ${dark ? "text-[#7EB6FF]" : "text-blue"}`}>{icon}</span>
      <span className="min-w-0 break-words">{children}</span>
    </li>
  );
}

function EmailLine({ address, fallback, dark }: { address: string; fallback: string; dark?: boolean }) {
  if (!address) return <>{fallback}</>;
  return (
    <a href={`mailto:${address}`} className={`font-semibold underline-offset-4 hover:underline ${dark ? "text-white" : "text-ink"}`}>
      {address}
    </a>
  );
}

function ContactCards({ salesEmail, supportEmail }: { salesEmail: string; supportEmail: string }) {
  return (
    <>
      <section className="rounded-2xl border border-line bg-mark p-5 text-white sm:p-6">
        <Icon dark>
          <BriefcaseGlyph />
        </Icon>
        <h2 className="mt-4 text-[1.15rem] font-bold tracking-[-0.02em]">Sales</h2>
        <p className="mt-1 text-[14px] leading-relaxed text-white/70">Plans, pricing, and moving your team onto email at your own domain.</p>
        <ul className="mt-4 divide-y divide-white/10 border-t border-white/10">
          <Row dark icon={<MailGlyph />}>
            <EmailLine dark address={salesEmail} fallback="Choose Sales enquiry in the form." />
          </Row>
          <Row dark icon={<RupeeGlyph />}>
            <CheapestPlan />{" "}
            <Link href="/pricing" className="font-semibold text-white underline-offset-4 hover:underline">
              See plans
            </Link>
          </Row>
          <Row dark icon={<ClockGlyph />}>
            {REPLY_TIME}
          </Row>
        </ul>
      </section>

      <section className="rounded-2xl border border-line bg-paper p-5 sm:p-6">
        <Icon>
          <LifebuoyGlyph />
        </Icon>
        <h2 className="mt-4 text-[1.15rem] font-bold tracking-[-0.02em] text-ink">Technical support</h2>
        <p className="mt-1 text-[14px] leading-relaxed text-body">For existing customers: {SUPPORT_SCOPE}</p>
        <ul className="mt-4 divide-y divide-line border-t border-line">
          <Row icon={<MailGlyph />}>
            <EmailLine address={supportEmail} fallback="Choose Technical support in the form." />
          </Row>
          <Row icon={<DomainGlyph />}>Include your company domain so we can find your workspace quickly.</Row>
        </ul>
      </section>
    </>
  );
}

async function LiveContactCards() {
  await connection();
  let salesEmail = "";
  let supportEmail = "";
  try {
    const { settings } = await readPlatformSettings();
    salesEmail = String(settings.salesEmail || "");
    supportEmail = String(settings.supportEmail || "");
  } catch {
    // The page still works without the database; the cards point to the form instead.
  }
  return <ContactCards salesEmail={salesEmail} supportEmail={supportEmail} />;
}

export default function SupportPage() {
  return (
    <Container className="pb-20">
      <PageIntro
        crumb="Support"
        eyebrow="Support"
        title="Talk to the SurfSync team."
        lead="Questions about plans, setting up your domain, mailboxes, or a payment. Send the form and the right person replies by email."
      />
      <div className="mt-10 grid items-start gap-6 lg:grid-cols-[minmax(0,1.45fr)_minmax(280px,0.75fr)]">
        <SupportForm />
        <aside className="grid gap-4 lg:sticky lg:top-24">
          <Suspense fallback={<ContactCards salesEmail="" supportEmail="" />}>
            <LiveContactCards />
          </Suspense>
          <section className="rounded-2xl border border-line bg-paper p-5 sm:p-6">
            <Icon>
              <BookGlyph />
            </Icon>
            <h2 className="mt-4 text-[1.15rem] font-bold tracking-[-0.02em] text-ink">Setting up?</h2>
            <p className="mt-1 text-[14px] leading-relaxed text-body">
              The documentation walks through every step, from payment to the first email, including the exact DNS records.
            </p>
            <div className="mt-4">
              <ButtonLink href="/docs" variant="secondary">
                Read the documentation
              </ButtonLink>
            </div>
          </section>
        </aside>
      </div>
    </Container>
  );
}
