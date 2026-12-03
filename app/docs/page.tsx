import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { ButtonLink, Container, PageIntro } from "@/components/chrome";
import { DocsToc, type DocsTocGroup } from "@/components/DocsToc";
import { formatInrPaise, formatPrice } from "@/lib/format";
import { GST_PERCENT, monthlyTotalPaise } from "@/lib/plans";
import { getPublicPlans } from "@/lib/public-plans";

export const metadata: Metadata = {
  title: "Documentation",
  description: "How SurfSync Mail works, step by step: plans, payment, workspace, domain and DNS, mailboxes, webmail, billing, and security.",
};

const MX_HOST = (process.env.MAIL_MX_HOST || "mail.surfsyncinfotech.xyz").trim().toLowerCase();
const SPF_HOST = (process.env.SPF_INCLUDE || "mail.surfsyncinfotech.xyz").trim().toLowerCase();

const toc: DocsTocGroup[] = [
  {
    group: "Getting started",
    items: [
      { id: "overview", title: "How it fits together" },
      { id: "roles", title: "Who does what" },
      { id: "plans", title: "Choose a plan" },
      { id: "checkout", title: "Company details and payment" },
      { id: "workspace", title: "Your workspace is created" },
      { id: "first-sign-in", title: "First sign-in" },
    ],
  },
  {
    group: "Your domain",
    items: [
      { id: "add-domain", title: "Add your domain" },
      { id: "dns-records", title: "Add the DNS records" },
      { id: "verify-domain", title: "Verify the domain" },
    ],
  },
  {
    group: "Mailboxes and people",
    items: [
      { id: "mailboxes", title: "Create mailboxes" },
      { id: "manage-mailboxes", title: "Reset, suspend, delete" },
      { id: "aliases", title: "Aliases" },
    ],
  },
  {
    group: "Using webmail",
    items: [
      { id: "employee-sign-in", title: "Employee sign-in" },
      { id: "mail", title: "Reading and sending mail" },
      { id: "organise", title: "Folders, stars, and labels" },
      { id: "contacts-calendar", title: "Contacts and calendar" },
      { id: "settings", title: "Signature and settings" },
    ],
  },
  {
    group: "Account",
    items: [
      { id: "storage", title: "Storage and limits" },
      { id: "billing", title: "Billing and renewal" },
      { id: "suspension", title: "Suspension" },
      { id: "security", title: "Security" },
      { id: "platform", title: "The SurfSync team" },
    ],
  },
  {
    group: "Help",
    items: [
      { id: "troubleshooting", title: "Troubleshooting" },
      { id: "faq", title: "Questions" },
    ],
  },
];

/* ------------------------------------------------------------- building blocks */

/** Section titles written as "1. Choose a plan" show a "Step 1" label above a clean heading. */
function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  const step = title.match(/^(\d+)\.\s+(.*)$/);
  return (
    <section id={id} className="scroll-mt-28">
      {step ? <p className="text-[12px] font-semibold uppercase tracking-[0.14em] text-blue">Step {step[1]}</p> : null}
      <h2 className={`${step ? "mt-2" : ""} text-[1.75rem] font-bold leading-tight tracking-[-0.03em] text-ink`}>{step ? step[2] : title}</h2>
      <div className="mt-5 space-y-5 text-[16px] leading-[1.8] text-body">{children}</div>
    </section>
  );
}

function SubHeading({ children }: { children: ReactNode }) {
  return <h3 className="pt-3 text-[1.1rem] font-semibold tracking-[-0.02em] text-ink">{children}</h3>;
}

function Steps({ items }: { items: ReactNode[] }) {
  return (
    <ol className="space-y-3 rounded-2xl border border-doc-card-line bg-doc-card p-5 sm:p-6">
      {items.map((item, index) => (
        <li key={index} className="flex gap-3.5">
          <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-blue text-[13px] font-bold text-white">{index + 1}</span>
          <span className="min-w-0">{item}</span>
        </li>
      ))}
    </ol>
  );
}

function Bullets({ items }: { items: ReactNode[] }) {
  return (
    <ul className="space-y-2.5">
      {items.map((item, index) => (
        <li key={index} className="flex gap-3">
          <span className="mt-[0.75em] size-1.5 shrink-0 rounded-full bg-blue" aria-hidden="true" />
          <span className="min-w-0">{item}</span>
        </li>
      ))}
    </ul>
  );
}

function Note({ title, children, tone = "info" }: { title: string; children: ReactNode; tone?: "info" | "warn" }) {
  return (
    <aside
      className={`rounded-2xl border border-l-4 px-5 py-4 text-[15px] leading-relaxed ${
        tone === "warn" ? "border-[#f59e0b]/40 border-l-[#f59e0b] bg-[#f59e0b]/10" : "border-doc-card-line border-l-blue bg-doc-card"
      }`}
    >
      <p className="font-semibold text-ink">{title}</p>
      <div className="mt-1 text-body">{children}</div>
    </aside>
  );
}

function Code({ children }: { children: ReactNode }) {
  return (
    <code className="rounded-md border border-doc-card-line bg-doc-chip px-1.5 py-0.5 font-mono text-[0.85em] text-ink [overflow-wrap:anywhere]">
      {children}
    </code>
  );
}

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto rounded-2xl border border-doc-card-line bg-doc-card">
      <table className="w-full min-w-[560px] border-collapse text-left text-[14.5px]">
        <thead>
          <tr className="border-b border-doc-card-line">
            {head.map((cell) => (
              <th key={cell} className="px-5 py-3.5 text-[12px] font-semibold uppercase tracking-[0.1em] text-blue">
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-doc-card-line">
          {rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} className="px-5 py-3.5 align-top leading-relaxed text-body">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DnsRecord({ name, type, host, value, extra, why }: { name: string; type: string; host: string; value: string; extra?: ReactNode; why: string }) {
  return (
    <div className="rounded-2xl border border-doc-card-line bg-doc-card p-5">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[14px]">
        <span className="rounded-full bg-blue px-3 py-0.5 text-[12px] font-bold text-white">{name}</span>
        <span>
          <span className="text-faint">Type</span> <b className="text-ink">{type}</b>
        </span>
        <span>
          <span className="text-faint">Host</span> <Code>{host}</Code>
        </span>
        {extra ? <span className="text-body">{extra}</span> : null}
      </div>
      <p className="mt-4 text-[12px] font-semibold uppercase tracking-[0.1em] text-faint">Value</p>
      <p className="mt-1.5 rounded-lg border border-doc-card-line bg-doc-chip px-3.5 py-2.5 font-mono text-[13.5px] leading-relaxed text-ink [overflow-wrap:anywhere]">
        {value}
      </p>
      <p className="mt-3 text-[14.5px] leading-relaxed text-body">{why}</p>
    </div>
  );
}

function MobileToc() {
  return (
    <details className="mt-10 rounded-2xl border border-doc-card-line bg-doc-card px-5 py-4 lg:hidden">
      <summary className="cursor-pointer text-[15px] font-semibold text-ink">On this page</summary>
      <div className="mt-4 space-y-4 text-[14.5px]">
        {toc.map((group) => (
          <div key={group.group}>
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-blue">{group.group}</p>
            <ul className="mt-1.5 space-y-1">
              {group.items.map((item) => (
                <li key={item.id}>
                  <a href={`#${item.id}`} className="block py-1 text-nav hover:text-blue">
                    {item.title}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </details>
  );
}

/* ---------------------------------------------------------------------- page */

export default async function DocsPage() {
  const plans = await getPublicPlans();
  return (
    <div className="bg-paper">
      <Container className="pb-24">
        <PageIntro
          crumb="Documentation"
          eyebrow="Documentation"
          title="How SurfSync Mail works."
          lead="Every step from choosing a plan to the first email on your own domain: what you do, what happens behind it, and what to check when something does not look right."
        >
          <ButtonLink href="#plans" className="!h-[51px] !rounded-md !px-6 !text-[15px]">
            Start with step 1
          </ButtonLink>
          <ButtonLink href="/support" variant="secondary" className="!h-[51px] !rounded-md !px-6 !text-[15px]">
            Ask the team
          </ButtonLink>
        </PageIntro>

        <MobileToc />

        <div className="mt-12 grid grid-cols-[minmax(0,1fr)] gap-12 border-t border-line pt-12 lg:mt-16 lg:grid-cols-[250px_minmax(0,1fr)] lg:gap-16">
          <aside className="hidden lg:block">
            <div className="sticky top-24">
              <DocsToc groups={toc} />
            </div>
          </aside>

        <article className="max-w-[740px] space-y-16">
          <Section id="overview" title="How it fits together">
            <p>
              SurfSync Mail is business email hosting. A company buys a plan, connects the domain it already owns, and opens one mailbox
              for each person, such as <Code>priya@yourcompany.com</Code>. Everyone reads and sends mail in SurfSync webmail, and the
              company admin manages the domain, the mailboxes, and the subscription from one place.
            </p>
            <Steps
              items={[
                <>A visitor compares plans on this website and picks one.</>,
                <>They enter the company details and pay the monthly price plus GST.</>,
                <>The payment is confirmed with the payment provider and the company workspace is created with its admin account.</>,
                <>The company admin adds the company domain and publishes four DNS records.</>,
                <>Once the records are verified, the admin opens mailboxes for the team, within the plan limit.</>,
                <>Each employee signs in to their own mailbox and uses webmail, contacts, and calendar.</>,
              ]}
            />
          </Section>

          <Section id="roles" title="Who does what">
            <Table
              head={["Role", "Who it is", "What they can do"]}
              rows={[
                [<b key="v" className="text-ink">Visitor</b>, "Anyone on this website", "Compare plans, buy a plan, read these docs, contact the team."],
                [
                  <b key="c" className="text-ink">Company admin</b>,
                  "The person named as administrator at checkout",
                  "Manage the company's domains, DNS verification, mailboxes, aliases, employees, profile, and payment history.",
                ],
                [<b key="e" className="text-ink">Employee</b>, "A person with a mailbox", "Use their own mailbox: mail, folders, contacts, calendar, signature, and password."],
                [
                  <b key="s" className="text-ink">SurfSync team</b>,
                  "Platform administrators",
                  "Manage plans and companies, review payments and reports, and handle support enquiries.",
                ],
              ]}
            />
            <p>
              Every company sees only its own data. An admin manages only their own company, and an employee sees only their own mailbox.
            </p>
          </Section>

          <Section id="plans" title="1. Choose a plan">
            <p>
              Every plan includes the same mailbox and webmail. Plans differ in the number of mailboxes and the storage each mailbox gets.
              Storage is per mailbox, not shared. Prices below are monthly; GST at {GST_PERCENT}% is added at checkout.
            </p>
            <Table
              head={["Plan", "Mailboxes", "Storage each", "Price / month", "You pay (incl. GST)"]}
              rows={plans.map((plan) => [
                <Link key={plan.id} href={`/pricing/${plan.id}`} className="font-semibold text-blue hover:underline">
                  {plan.name}
                </Link>,
                String(plan.mailboxes),
                `${plan.storagePerMailboxGb} GB`,
                formatPrice(plan.priceMonthlyInr),
                formatInrPaise(monthlyTotalPaise(plan)),
              ])}
            />
            <p>
              Pick the plan by the number of people who need their own address. A shared address such as <Code>accounts@</Code> can be an
              alias of an existing mailbox instead of a mailbox of its own (see <a className="font-semibold text-blue hover:underline" href="#aliases">Aliases</a>).
            </p>
          </Section>

          <Section id="checkout" title="2. Company details and payment">
            <p>
              Choose a plan on the <Link href="/pricing" className="font-semibold text-blue hover:underline">pricing page</Link> and
              continue. The checkout asks for:
            </p>
            <Table
              head={["Field", "What to enter", "Rules"]}
              rows={[
                ["Company name", "Your registered or trading name", "2 to 120 characters."],
                ["Company domain", <Code key="d">northwind.co</Code>, "Domain only: no www, no https://, no @. You must be able to edit its DNS."],
                ["Admin full name", "The person who will manage the workspace", "2 to 80 characters."],
                ["Business email", <Code key="e">ananya@northwind.co</Code>, "Must be on the company domain. Gmail or other free addresses are not accepted."],
                ["Contact number", <Code key="p">9876543210</Code>, "10-digit Indian mobile starting with 6, 7, 8, or 9. A leading +91 is fine."],
              ]}
            />
            <SubHeading>Paying</SubHeading>
            <Steps
              items={[
                <>Save the company details. You see the amount for this month, including GST.</>,
                <>Choose <b className="text-ink">Card</b>, <b className="text-ink">UPI</b> (scan a QR code or enter a UPI id), or <b className="text-ink">Net banking</b>. Payment runs through Razorpay.</>,
                <>Finish the payment in the Razorpay window or in your UPI app.</>,
                <>When the payment is confirmed you see <b className="text-ink">Payment received</b>, with a request number and a <b className="text-ink">Download receipt</b> button (save it as PDF).</>,
              ]}
            />
            <Note title="How payment is confirmed">
              A payment counts only after our server checks it with Razorpay: the signature, the amount, the currency, and that it was
              captured. Reaching a success page in the browser alone never activates a plan.
            </Note>
            <p>The receipt records the monthly charge including GST. It is a payment receipt, not a GST tax invoice.</p>
          </Section>

          <Section id="workspace" title="3. Your workspace is created">
            <p>As soon as the payment is confirmed, SurfSync creates the company workspace:</p>
            <Bullets
              items={[
                <>a <b className="text-ink">company record</b> with the name you entered, marked active;</>,
                <>the <b className="text-ink">company admin account</b> for the business email you entered;</>,
                <>the <b className="text-ink">subscription</b>: plan, monthly billing, and a renewal date one month after payment;</>,
                <>the <b className="text-ink">plan limits</b>: the number of mailboxes and the storage per mailbox.</>,
              ]}
            />
            <p>
              The SurfSync team then shares the admin sign-in details with you: the admin email and a temporary password. The temporary
              password is shown only once, so store it safely and change it after the first sign-in.
            </p>
            <Note title="Paid but have not heard from us?">
              Write to us from the <Link href="/support" className="font-semibold text-blue hover:underline">support page</Link> with the request
              number from your receipt and the company domain.
            </Note>
          </Section>

          <Section id="first-sign-in" title="4. First sign-in">
            <Steps
              items={[
                <>Sign in to the Company Admin panel with the admin email and the temporary password.</>,
                <>Change the password straight away (Account settings). Use 8 to 72 characters with at least one letter and one number.</>,
                <>Open the dashboard. It shows the company status, plan, renewal date, mailboxes used of the allowance, storage used, and your domains.</>,
              ]}
            />
            <p>A sign-in lasts 12 hours. After that, sign in again.</p>
          </Section>

          <Section id="add-domain" title="5. Add your domain">
            <Steps
              items={[
                <>In the Company Admin panel, open <b className="text-ink">Domains</b> and add your domain, for example <Code>northwind.co</Code>.</>,
                <>SurfSync generates four DNS records for that domain, including a signing key (DKIM) made only for it.</>,
                <>Keep that screen open, or come back to it: you copy the records into your DNS provider in the next step.</>,
              ]}
            />
            <p>
              A domain can belong to one SurfSync company only. Enter the bare domain (<Code>northwind.co</Code>), not{" "}
              <Code>www.northwind.co</Code>.
            </p>
          </Section>

          <Section id="dns-records" title="6. Add the DNS records">
            <p>
              Sign in where your domain&apos;s DNS is managed (your registrar, such as GoDaddy, Hostinger, or Namecheap, or a DNS service like
              Cloudflare) and add these four records. Copy the exact values from your panel; the DKIM value is unique to your domain.
            </p>
            <div className="space-y-3">
              <DnsRecord
                name="MX"
                type="MX"
                host="@"
                value={MX_HOST}
                extra={<>Priority <Code>10</Code></>}
                why="Tells the internet to deliver mail for your domain to SurfSync."
              />
              <DnsRecord
                name="SPF"
                type="TXT"
                host="@"
                value={`v=spf1 mx include:${SPF_HOST} -all`}
                why="Lists the servers allowed to send mail as your domain, so your mail is not marked as spam."
              />
              <DnsRecord
                name="DKIM"
                type="TXT"
                host="surfsync._domainkey"
                value="v=DKIM1; k=rsa; p=… (a long key, unique to your domain: copy it from your panel)"
                why="A public key that lets receivers check that your messages were not changed on the way."
              />
              <DnsRecord
                name="DMARC"
                type="TXT"
                host="_dmarc"
                value="v=DMARC1; p=none; rua=mailto:dmarc@yourdomain"
                why="Tells receivers what to do with mail that fails the checks, and where to send reports."
              />
            </div>
            <SubHeading>Things that often go wrong</SubHeading>
            <Bullets
              items={[
                <>
                  <b className="text-ink">Host names.</b> Many providers add your domain automatically. Enter <Code>surfsync._domainkey</Code>, not{" "}
                  <Code>surfsync._domainkey.northwind.co</Code>, unless your provider asks for the full name. <Code>@</Code> means the domain itself.
                </>,
                <>
                  <b className="text-ink">Only one SPF record.</b> A domain may have a single <Code>v=spf1</Code> record. If one already exists, replace
                  it with the SurfSync value; two SPF records make both fail.
                </>,
                <>
                  <b className="text-ink">Old mail provider.</b> If the domain already receives mail somewhere else, remove the old MX records when
                  you switch, so all mail arrives at SurfSync.
                </>,
                <>
                  <b className="text-ink">Long DKIM values.</b> Paste the whole value in one go. If your provider splits it into several quoted
                  parts, that is fine.
                </>,
                <>
                  <b className="text-ink">Exact values.</b> Copy and paste rather than typing. A missing character or an extra space means the check
                  does not match.
                </>,
              ]}
            />
          </Section>

          <Section id="verify-domain" title="7. Verify the domain">
            <Steps
              items={[
                <>After saving the records, wait a few minutes. DNS changes usually appear within an hour, and can take up to 48 hours.</>,
                <>In <b className="text-ink">Domains</b>, choose <b className="text-ink">Verify</b>.</>,
                <>SurfSync looks up your public DNS and checks MX, SPF, DKIM, and DMARC separately. The result shows which ones match.</>,
                <>When all four match, the domain is marked <b className="text-ink">verified</b>. You can verify again at any time.</>,
              ]}
            />
            <Note title="Mailboxes need a verified domain">
              You can create mailboxes and aliases only on a verified domain. If verification fails, the result shows which record did not
              match; fix that one record and verify again.
            </Note>
          </Section>

          <Section id="mailboxes" title="8. Create mailboxes">
            <Steps
              items={[
                <>Open <b className="text-ink">Mailboxes</b> (or <b className="text-ink">Team</b>) and add a person: their address, such as <Code>priya@northwind.co</Code>, and optionally their name.</>,
                <>SurfSync checks that the domain is verified, that the address is free, and that the plan still has an unused mailbox.</>,
                <>The mailbox and the person&apos;s sign-in are created. A <b className="text-ink">temporary password</b> is shown once. Give it to the person privately.</>,
                <>The person signs in and changes the password.</>,
              ]}
            />
            <p>
              Each mailbox gets the plan&apos;s storage. If the plan allows five mailboxes, a sixth cannot be created; this limit is checked by
              the server, not only in the panel. Addresses may use letters, numbers, dots, dashes, and underscores, and must start and end with a
              letter or number, for example <Code>info@</Code>, <Code>sales@</Code>, <Code>hr@</Code>, <Code>priya.shah@</Code>.
            </p>
            <p>The mailbox list shows each address, the person&apos;s name, status, storage used, and when they last signed in.</p>
          </Section>

          <Section id="manage-mailboxes" title="Reset, suspend, delete">
            <Bullets
              items={[
                <>
                  <b className="text-ink">Reset password:</b> the admin sets a new temporary password for a mailbox, shown once. Use it when someone
                  forgets their password.
                </>,
                <>
                  <b className="text-ink">Delete:</b> removes the mailbox and the person&apos;s sign-in and frees one mailbox in the plan. This cannot be
                  undone, so check the address first.
                </>,
                <>
                  <b className="text-ink">Suspension:</b> when a company is suspended, all its mailboxes are suspended too and employees cannot sign in
                  until it is reactivated (see <a className="font-semibold text-blue hover:underline" href="#suspension">Suspension</a>).
                </>,
              ]}
            />
          </Section>

          <Section id="aliases" title="Aliases">
            <p>
              An alias is an extra address that belongs to an existing mailbox. For example, <Code>sales@northwind.co</Code> can be an alias
              of <Code>priya@northwind.co</Code>, so the team gets a shared address without using another mailbox from the plan.
            </p>
            <Bullets
              items={[
                <>The alias must be on one of your verified domains.</>,
                <>It cannot be an address that is already a mailbox, a sign-in, or another alias.</>,
                <>The mailbox it points to must belong to your company and be active.</>,
                <>Aliases can be removed at any time. If the mailbox is deleted, its aliases go with it.</>,
              ]}
            />
          </Section>

          <Section id="employee-sign-in" title="9. Employee sign-in">
            <Steps
              items={[
                <>Sign in to SurfSync webmail with your full mailbox address and the temporary password from your admin.</>,
                <>Change the password from <b className="text-ink">Settings</b>.</>,
                <>Your inbox opens. Sign-ins last 12 hours; signing out ends the session on that device.</>,
              ]}
            />
            <p>If your company or your mailbox is suspended, sign-in is refused with a message to contact your company admin.</p>
          </Section>

          <Section id="mail" title="Reading and sending mail">
            <Bullets
              items={[
                <>Folders: <b className="text-ink">Inbox</b>, <b className="text-ink">Sent</b>, <b className="text-ink">Drafts</b>, <b className="text-ink">Trash</b>, and <b className="text-ink">Spam</b>, each with total and unread counts.</>,
                <>Compose a message with a recipient, subject, and text. A copy is saved in Sent.</>,
                <>Mail to another SurfSync mailbox arrives in that person&apos;s inbox directly. Mail to other addresses is handed to the SurfSync mail server for delivery.</>,
                <>To protect your domain&apos;s reputation, each mailbox can send up to 30 messages a minute.</>,
                <>Each message counts toward the mailbox storage. Sending stops if the mailbox or the company is out of storage.</>,
              ]}
            />
          </Section>

          <Section id="organise" title="Folders, stars, and labels">
            <Table
              head={["Action", "What it does"]}
              rows={[
                ["Mark read / unread", "Changes the unread count of the folder."],
                ["Star", "Shows the message in the Starred view."],
                ["Important", "Shows the message in the Important view."],
                ["Labels", "Up to 20 labels per message, each up to 40 characters, such as Clients or Invoices."],
                ["Move", "Moves messages between Inbox, Spam, and Trash. Only your own messages can go to Sent or Drafts."],
                ["Delete", "Moves the message to Trash. Deleting it again from Trash removes it for good and frees its storage."],
                ["Restore", "Takes a message out of Trash, back to Inbox (or to Sent for messages you wrote)."],
              ]}
            />
            <p>You can act on up to 200 messages at once.</p>
          </Section>

          <Section id="contacts-calendar" title="Contacts and calendar">
            <SubHeading>Contacts</SubHeading>
            <Bullets
              items={[
                <>Save a name, email, phone, organisation, and notes. A contact needs at least a name or an email.</>,
                <>Each email address can be saved once; mark frequent contacts as favourites so they come first.</>,
                <>Search by name, email, or organisation. Your contacts are private to your mailbox.</>,
              ]}
            />
            <SubHeading>Calendar</SubHeading>
            <Bullets
              items={[
                <>Create events with a title, start and end time, location, description, an all-day option, and a colour.</>,
                <>The end must be after the start, and an event can last up to one year.</>,
                <>The calendar shows events for the range you are viewing. Your calendar is private to your mailbox.</>,
              ]}
            />
          </Section>

          <Section id="settings" title="Signature and settings">
            <Bullets
              items={[
                <><b className="text-ink">Display name</b>: how your name appears.</>,
                <><b className="text-ink">Signature</b>: up to 5000 characters, optionally added to replies.</>,
                <><b className="text-ink">Preferences</b>: theme (system, light, dark), messages per page, reading pane position, time zone, mark as read when opened, conversation view, and desktop notifications.</>,
                <><b className="text-ink">Password</b>: changing it signs you out on every other device.</>,
              ]}
            />
          </Section>

          <Section id="storage" title="Storage and limits">
            <Table
              head={["Limit", "How it works"]}
              rows={[
                ["Mailboxes", "The plan's number of mailboxes. Checked on the server each time a mailbox is created."],
                ["Storage per mailbox", "The plan's storage for each mailbox, for example 10 GB on Desk."],
                ["Company storage", "Storage per mailbox × number of mailboxes in the plan."],
                ["Freeing space", "Delete messages from Trash. Moving to Trash alone does not free space."],
                ["Sending rate", "Up to 30 messages a minute per mailbox."],
              ]}
            />
            <p>The admin dashboard shows storage used against the allowance for the whole company and for each mailbox.</p>
          </Section>

          <Section id="billing" title="Billing and renewal">
            <Bullets
              items={[
                <>Plans are billed monthly: the plan price plus {GST_PERCENT}% GST.</>,
                <>The renewal date is shown on the admin dashboard and in billing.</>,
                <>The payment history lists each payment with its amount, GST, method, and status.</>,
                <>To change plan, add mailboxes, or ask about annual billing, contact the team from the <Link href="/support" className="font-semibold text-blue hover:underline">support page</Link> and choose <b className="text-ink">Billing and payments</b>.</>,
              ]}
            />
          </Section>

          <Section id="suspension" title="Suspension">
            <p>The SurfSync team can suspend a company, for example after an unpaid renewal or misuse, and reactivate it later.</p>
            <Bullets
              items={[
                <>While suspended, employees cannot sign in and mail cannot be sent from the company&apos;s mailboxes.</>,
                <>The company admin can still sign in to see the account and billing, but cannot change domains, mailboxes, or aliases.</>,
                <>Mailboxes and their mail are kept. When the company is reactivated, everything works again.</>,
              ]}
            />
          </Section>

          <Section id="security" title="Security">
            <Bullets
              items={[
                <><b className="text-ink">Passwords</b> are 8 to 72 characters with at least one letter and one number, and are stored only as secure hashes.</>,
                <><b className="text-ink">Sessions</b> last 12 hours. Signing out ends that session; you can also sign out of every device at once.</>,
                <><b className="text-ink">Password changes and resets</b> end all other sessions for that account.</>,
                <><b className="text-ink">Password reset codes</b> are single-use and expire after 30 minutes.</>,
                <><b className="text-ink">Company isolation</b>: each company sees only its own domains, mailboxes, and data; each employee only their own mailbox.</>,
                <><b className="text-ink">Activity log</b>: sign-ins, failed sign-ins, and admin actions (domains, mailboxes, aliases, settings) are recorded. Passwords are never recorded.</>,
                <><b className="text-ink">Mail server credentials</b> stay on SurfSync servers and are never sent to your browser.</>,
              ]}
            />
            <Note title="We never ask for your password" tone="warn">
              The SurfSync team will never ask for your password by email, phone, or the support form. Do not include passwords or private
              mailbox contents in messages to us.
            </Note>
          </Section>

          <Section id="platform" title="The SurfSync team">
            <p>Behind the scenes, the SurfSync team runs the platform:</p>
            <Bullets
              items={[
                <>keeps the plan list, prices, mailbox counts, and storage up to date;</>,
                <>can open a workspace for a company directly, for example for a migration agreed with sales;</>,
                <>monitors companies, domains, mailboxes, payments, storage, and server capacity;</>,
                <>suspends or reactivates companies when needed;</>,
                <>answers the enquiries sent from the support page.</>,
              ]}
            />
          </Section>

          <Section id="troubleshooting" title="Troubleshooting">
            <Table
              head={["What you see", "What to do"]}
              rows={[
                ["Domain verification fails for one record", "Compare that record with the panel value character by character, check the host name, wait for DNS to update, and verify again."],
                ["SPF does not match", "Make sure there is only one v=spf1 record and that it is exactly the SurfSync value."],
                ['"The domain must be verified" when creating a mailbox', "Verify the domain first (step 7). Mailboxes can only be created on verified domains."],
                ['"Mailbox limit reached"', "All mailboxes in the plan are in use. Delete one you no longer need, use an alias, or ask us about a larger plan."],
                ['"This address is already in use"', "The address is already a mailbox, a sign-in, or an alias. Pick another."],
                ['"This session has ended"', "You signed out, changed your password, or the 12 hours passed. Sign in again."],
                ['"This mailbox is suspended"', "Your company or mailbox is suspended. Contact your company admin."],
                ['"Mailbox storage limit reached"', "Empty the Trash to free space, or ask your admin about the plan."],
                ['"Sending limit reached"', "Wait a minute; each mailbox can send up to 30 messages a minute."],
              ]}
            />
          </Section>

          <Section id="faq" title="Questions">
            <div className="divide-y divide-doc-card-line overflow-hidden rounded-2xl border border-doc-card-line bg-doc-card px-5">
              {[
                ["Do I need to own a domain?", "Yes. SurfSync hosts email on a domain you already own, and you need access to its DNS settings."],
                ["Is storage shared between mailboxes?", "No. Each mailbox has its own storage, as stated on the plan."],
                ["Can one company use more than one domain?", "Yes. Add and verify each domain; mailboxes and aliases can be created on any verified domain of the company."],
                ["What happens to old mail at my previous provider?", "It stays there. Switching the MX record sends new mail to SurfSync. Ask us if you need help planning a move."],
                ["Can I get an invoice for my payment?", "Every payment has a receipt you can download as PDF, and the payment history is in billing. For GST invoices, contact us."],
                ["How do I contact you?", "Use the support page. Choose the enquiry type that fits so the right person replies."],
              ].map(([question, answer]) => (
                <details key={question} className="group py-4">
                  <summary className="cursor-pointer list-none text-[16px] font-semibold text-ink [&::-webkit-details-marker]:hidden">{question}</summary>
                  <p className="mt-2 max-w-[62ch] text-[15px] leading-relaxed text-body">{answer}</p>
                </details>
              ))}
            </div>
          </Section>

          <section className="rounded-2xl bg-blue p-6 text-white sm:p-8">
            <h2 className="text-[1.4rem] font-bold tracking-[-0.03em] text-white">Still stuck?</h2>
            <p className="mt-2 max-w-[52ch] text-[15px] leading-relaxed text-white/85">
              Send us a message with your company domain and what you tried. The right person replies by email.
            </p>
            <div className="mt-5 flex flex-wrap gap-3">
              <Link
                href="/support"
                className="inline-flex h-10 items-center justify-center rounded-lg bg-white px-4 text-[14px] font-semibold text-[#1d4ed8] transition-colors hover:bg-white/90"
              >
                Contact support
              </Link>
              <Link
                href="/pricing"
                className="inline-flex h-10 items-center justify-center rounded-lg border border-white/50 px-4 text-[14px] font-semibold text-white transition-colors hover:bg-white/10"
              >
                See plans
              </Link>
            </div>
          </section>
        </article>
        </div>
      </Container>
    </div>
  );
}
