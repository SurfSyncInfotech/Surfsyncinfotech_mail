// Generates postman/SurfSync-Panel-APIs.postman_collection.json and postman/SurfSync-Local.postman_environment.json.
// Run from the project folder:  node scripts/build-postman-panel.cjs
const fs = require("fs");
const path = require("path");

const tokens = { admin: "{{adminToken}}", company: "{{companyToken}}", ada: "{{adaToken}}", bob: "{{bobToken}}", fresh: "{{freshToken}}" };

function request(name, method, url, { token, body, expect = 200, save = [], pre = [], checks = [] } = {}) {
  const exec = [
    `pm.test(${JSON.stringify(`status ${expect}`)}, function () { pm.response.to.have.status(${expect}); });`,
    ...checks,
  ];
  if (save.length) {
    exec.push("let body = {}; try { body = pm.response.json(); } catch (e) {}");
    for (const [variable, expression] of save) {
      exec.push(`try { const v = ${expression}; if (v !== undefined && v !== null) pm.collectionVariables.set(${JSON.stringify(variable)}, String(v)); } catch (e) {}`);
    }
  }
  const [pathPart, query] = url.split("?");
  const item = {
    name,
    event: [{ listen: "test", script: { type: "text/javascript", exec } }],
    request: {
      method,
      header: body ? [{ key: "Content-Type", value: "application/json" }] : [],
      url: {
        raw: `{{baseUrl}}${url}`,
        host: ["{{baseUrl}}"],
        path: pathPart.replace(/^\//, "").split("/"),
        ...(query ? { query: query.split("&").map((pair) => ({ key: pair.split("=")[0], value: pair.split("=").slice(1).join("=") })) } : {}),
      },
    },
  };
  if (pre.length) item.event.push({ listen: "prerequest", script: { type: "text/javascript", exec: pre } });
  if (token) item.request.auth = { type: "bearer", bearer: [{ key: "token", value: tokens[token], type: "string" }] };
  if (body) item.request.body = { mode: "raw", raw: JSON.stringify(body, null, 2), options: { raw: { language: "json" } } };
  return item;
}

const folder = (name, description, item) => ({ name, description, item });

const setup = [
  "const stamp = String(Date.now()).slice(-9);",
  "const domain = 'ss' + stamp + '.test';",
  "pm.collectionVariables.set('domain', domain);",
  "pm.collectionVariables.set('companyAdminEmail', 'admin@' + domain);",
  "pm.collectionVariables.set('adaEmail', 'ada@' + domain);",
  "pm.collectionVariables.set('bobEmail', 'bob@' + domain);",
  "pm.collectionVariables.set('aliasEmail', 'sales@' + domain);",
  "pm.collectionVariables.set('newPassword', 'Postman' + stamp + 'x');",
  "if (!pm.environment.get('adminEmail') || !pm.environment.get('adminPassword')) { throw new Error('Select the SurfSync Local environment and fill adminEmail and adminPassword first.'); }",
];

const collection = {
  info: {
    name: "SurfSync Mail - Panel APIs (local)",
    _postman_id: "5b1c2d3e-4f50-4a61-9b72-83c94da5e6f7",
    description: [
      "End-to-end check of every panel API. Run it with the Collection Runner from top to bottom.",
      "",
      "Before running:",
      "1. Start the API locally: npm run dev (http://localhost:3000).",
      "2. Import the SurfSync Local environment, select it, and fill adminEmail and adminPassword (the SUPER_ADMIN values from .env.local).",
      "",
      "It creates a new test company on a domain like ss123456789.test each run (a .test domain verifies without real DNS only in dev mode).",
      "It does not use Razorpay and does not send real email. Tokens are stored as collection variables and reused by later requests.",
      "Requests marked '-> 4xx' are negative tests: they pass when the API correctly refuses the request.",
    ].join("\n"),
    schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
  },
  variable: [
    "domain", "companyAdminEmail", "adaEmail", "bobEmail", "aliasEmail", "newPassword", "planId", "adminToken", "companyId",
    "companyAdminPassword", "companyToken", "adaPassword", "bobPassword", "adaToken", "bobToken", "aliasId", "messageId",
    "contactId", "eventId", "enquiryId", "freshToken",
  ].map((key) => ({ key, value: "" })),
  item: [
    folder("1. Public and Super Admin login", "Public plan list and super admin session.", [
      request("Plans (public)", "GET", "/api/plans", { pre: setup, save: [["planId", "body.plans[0].planId"]] }),
      request("Login super admin", "POST", "/api/auth/login", {
        body: { email: "{{adminEmail}}", password: "{{adminPassword}}" },
        save: [["adminToken", "body.token"]],
        checks: ["pm.test('role is super_admin', function () { pm.expect(pm.response.json().user.role).to.eql('super_admin'); });"],
      }),
      request("Me (super admin)", "GET", "/api/auth/me", { token: "admin" }),
      request("Me without token -> 401", "GET", "/api/auth/me", { expect: 401 }),
    ]),
    folder("2. Super Admin", "Platform settings, companies, domains, mailboxes, billing, reports, activity, support.", [
      request("Settings - read", "GET", "/api/admin/settings", { token: "admin" }),
      request("Settings - save", "PUT", "/api/admin/settings", { token: "admin", body: { supportEmail: "support@{{domain}}", gracePeriodDays: 7 } }),
      request("Settings - unknown key -> 400", "PUT", "/api/admin/settings", { token: "admin", body: { notASetting: 1 }, expect: 400 }),
      request("Create company (no payment)", "POST", "/api/admin/companies", {
        token: "admin",
        body: { companyName: "Postman Test {{domain}}", adminName: "Postman Admin", adminEmail: "{{companyAdminEmail}}", planId: "{{planId}}", billingCycle: "monthly" },
        expect: 201,
        save: [["companyId", "body.company.companyId"], ["companyAdminPassword", "body.temporaryPassword"]],
      }),
      request("Create company duplicate -> 409", "POST", "/api/admin/companies", {
        token: "admin",
        body: { companyName: "Duplicate", adminName: "Dup Admin", adminEmail: "{{companyAdminEmail}}", planId: "{{planId}}" },
        expect: 409,
      }),
      request("Companies list (existing)", "GET", "/api/admin/companies", { token: "admin" }),
      request("Dashboard (existing)", "GET", "/api/admin/dashboard", { token: "admin" }),
      request("Company detail", "GET", "/api/admin/companies/{{companyId}}", { token: "admin" }),
      request("Company detail unknown -> 404", "GET", "/api/admin/companies/cmp_doesnotexist", { token: "admin", expect: 404 }),
    ]),
    folder("3. Company Admin", "Account, domain, team, mailboxes, aliases, billing.", [
      request("Login company admin", "POST", "/api/auth/login", {
        body: { email: "{{companyAdminEmail}}", password: "{{companyAdminPassword}}" },
        save: [["companyToken", "body.token"]],
      }),
      request("Account - read", "GET", "/api/workspace/account", { token: "company" }),
      request("Account - update", "PUT", "/api/workspace/account", { token: "company", body: { name: "Postman Admin Updated", phone: "+91 98765 43210" } }),
      request("Company dashboard (existing)", "GET", "/api/company/dashboard", { token: "company" }),
      request("Add domain (existing)", "POST", "/api/domains", { token: "company", body: { domain: "{{domain}}" }, expect: 201 }),
      request("Verify domain (existing)", "POST", "/api/domains/verify", {
        token: "company",
        body: { domain: "{{domain}}" },
        checks: ["pm.test('domain verified (.test works only with npm run dev)', function () { pm.expect(pm.response.json().verified).to.eql(true); });"],
      }),
      request("Team invite - Ada", "POST", "/api/workspace/team/invite", {
        token: "company",
        body: { email: "{{adaEmail}}", name: "Ada Test" },
        expect: 201,
        save: [["adaPassword", "body.temporaryPassword"]],
      }),
      request("Team invite - Bob", "POST", "/api/workspace/team/invite", {
        token: "company",
        body: { email: "{{bobEmail}}", name: "Bob Test" },
        expect: 201,
        save: [["bobPassword", "body.temporaryPassword"]],
      }),
      request("Team invite same email -> 409", "POST", "/api/workspace/team/invite", { token: "company", body: { email: "{{adaEmail}}" }, expect: 409 }),
      request("Company mailboxes", "GET", "/api/company/mailboxes", { token: "company" }),
      request("Alias - create", "POST", "/api/workspace/aliases", {
        token: "company",
        body: { alias: "{{aliasEmail}}", mailbox: "{{adaEmail}}" },
        expect: 201,
        save: [["aliasId", "body.alias.aliasId"]],
      }),
      request("Alias - duplicate -> 409", "POST", "/api/workspace/aliases", { token: "company", body: { alias: "{{aliasEmail}}", mailbox: "{{adaEmail}}" }, expect: 409 }),
      request("Alias - list", "GET", "/api/workspace/aliases", { token: "company" }),
      request("Alias - delete", "DELETE", "/api/workspace/aliases/{{aliasId}}", { token: "company" }),
      request("Workspace billing", "GET", "/api/workspace/billing", { token: "company" }),
    ]),
    folder("4. Employee webmail", "Ada receives a message from Bob, then uses every webmail feature.", [
      request("Login Ada", "POST", "/api/auth/login", { body: { email: "{{adaEmail}}", password: "{{adaPassword}}" }, save: [["adaToken", "body.token"]] }),
      request("Login Bob", "POST", "/api/auth/login", { body: { email: "{{bobEmail}}", password: "{{bobPassword}}" }, save: [["bobToken", "body.token"]] }),
      request("Bob sends mail to Ada (existing)", "POST", "/api/mail/send", {
        token: "bob",
        body: { to: "{{adaEmail}}", subject: "Hello from Postman", body: "This message was sent by the Postman collection." },
        expect: 201,
      }),
      request("Folders", "GET", "/api/webmail/folders", { token: "ada" }),
      request("Inbox list (existing, with flags)", "POST", "/api/mail/list", {
        token: "ada",
        body: { folder: "inbox" },
        save: [["messageId", "body.messages[0].messageId"]],
      }),
      request("Read message (existing)", "POST", "/api/mail/read", { token: "ada", body: { messageId: "{{messageId}}" } }),
      request("Bob cannot read Ada's message -> 404", "POST", "/api/mail/read", { token: "bob", body: { messageId: "{{messageId}}" }, expect: 404 }),
      request("Mail update - read", "POST", "/api/mail/update", { token: "ada", body: { messageIds: ["{{messageId}}"], action: "read" } }),
      request("Mail update - star", "POST", "/api/mail/update", { token: "ada", body: { messageIds: ["{{messageId}}"], action: "star" } }),
      request("Mail update - important", "POST", "/api/mail/update", { token: "ada", body: { messageIds: ["{{messageId}}"], action: "important" } }),
      request("Mail update - label", "POST", "/api/mail/update", { token: "ada", body: { messageIds: ["{{messageId}}"], action: "label", label: "Clients" } }),
      request("Mail update - move to spam", "POST", "/api/mail/update", { token: "ada", body: { messageIds: ["{{messageId}}"], action: "move", folder: "spam" } }),
      request("Mail update - move to inbox", "POST", "/api/mail/update", { token: "ada", body: { messageIds: ["{{messageId}}"], action: "move", folder: "inbox" } }),
      request("Mail update - received mail to Sent -> 400", "POST", "/api/mail/update", {
        token: "ada",
        body: { messageIds: ["{{messageId}}"], action: "move", folder: "sent" },
        expect: 400,
      }),
      request("Mail update - delete (to Trash)", "POST", "/api/mail/update", { token: "ada", body: { messageIds: ["{{messageId}}"], action: "delete" } }),
      request("Mail update - restore", "POST", "/api/mail/update", { token: "ada", body: { messageIds: ["{{messageId}}"], action: "restore" } }),
      request("Contact - add", "POST", "/api/webmail/contacts", {
        token: "ada",
        body: { name: "Grace Hopper", email: "grace@example.org", organization: "Navy" },
        expect: 201,
        save: [["contactId", "body.contact.contactId"]],
      }),
      request("Contact - duplicate -> 409", "POST", "/api/webmail/contacts", { token: "ada", body: { name: "Grace again", email: "grace@example.org" }, expect: 409 }),
      request("Contacts - list", "GET", "/api/webmail/contacts?q=grace", { token: "ada" }),
      request("Contact - edit", "PUT", "/api/webmail/contacts/{{contactId}}", { token: "ada", body: { favorite: true } }),
      request("Contact - delete", "DELETE", "/api/webmail/contacts/{{contactId}}", { token: "ada" }),
      request("Event - add", "POST", "/api/webmail/calendar/events", {
        token: "ada",
        body: { title: "Team sync", startAt: "2026-12-01T10:00:00+05:30", endAt: "2026-12-01T10:30:00+05:30", location: "Room 2" },
        expect: 201,
        save: [["eventId", "body.event.eventId"]],
      }),
      request("Event - ends before start -> 400", "POST", "/api/webmail/calendar/events", {
        token: "ada",
        body: { title: "Bad", startAt: "2026-12-01T10:00:00Z", endAt: "2026-12-01T09:00:00Z" },
        expect: 400,
      }),
      request("Events - list", "GET", "/api/webmail/calendar/events?from=2026-11-01T00:00:00Z&to=2026-12-31T23:59:59Z", { token: "ada" }),
      request("Event - edit", "PUT", "/api/webmail/calendar/events/{{eventId}}", { token: "ada", body: { title: "Team sync (moved)" } }),
      request("Event - delete", "DELETE", "/api/webmail/calendar/events/{{eventId}}", { token: "ada" }),
      request("Settings - save", "PUT", "/api/webmail/settings", {
        token: "ada",
        body: { displayName: "Ada T", signature: "Regards,\nAda", preferences: { theme: "dark", pageSize: 50 } },
      }),
      request("Settings - read", "GET", "/api/webmail/settings", { token: "ada" }),
    ]),
    folder("5. Role isolation", "Each role is refused on the other roles' APIs.", [
      request("Employee -> admin API -> 403", "GET", "/api/admin/domains", { token: "ada", expect: 403 }),
      request("Company admin -> webmail API -> 403", "GET", "/api/webmail/folders", { token: "company", expect: 403 }),
      request("Employee -> company API -> 403", "GET", "/api/company/mailboxes", { token: "ada", expect: 403 }),
    ]),
    folder("6. Super Admin lists", "Platform-wide lists now include the test company.", [
      request("All domains", "GET", "/api/admin/domains?q={{domain}}", { token: "admin" }),
      request("All mailboxes", "GET", "/api/admin/mailboxes?companyId={{companyId}}", { token: "admin" }),
      request("Billing", "GET", "/api/admin/billing", { token: "admin" }),
      request("Reports", "GET", "/api/admin/reports?months=6", { token: "admin" }),
      request("Audit logs", "GET", "/api/admin/audit-logs?companyId={{companyId}}", { token: "admin" }),
    ]),
    folder("7. Support enquiries", "Public form API and the Super Admin inbox.", [
      request("Send enquiry (public)", "POST", "/api/support", {
        body: {
          fullName: "Postman Visitor",
          email: "visitor@{{domain}}",
          companyName: "Postman Co",
          phone: "",
          enquiryType: "sales",
          subject: "Testing from Postman",
          message: "This enquiry was sent by the Postman collection.",
          website: "",
        },
        expect: 201,
        save: [["enquiryId", "body.reference"]],
      }),
      request("Send enquiry invalid -> 400", "POST", "/api/support", {
        body: { fullName: "A", email: "bad", enquiryType: "nope", subject: "", message: "short" },
        expect: 400,
      }),
      request("Enquiries (super admin)", "GET", "/api/admin/support?status=new", { token: "admin" }),
      request("Enquiry - mark resolved", "PUT", "/api/admin/support/{{enquiryId}}", { token: "admin", body: { status: "resolved" } }),
    ]),
    folder("8. Suspension", "Suspending the company blocks its employees; restoring lets them back in.", [
      request("Suspend company (existing)", "POST", "/api/admin/companies/status", { token: "admin", body: { companyId: "{{companyId}}", status: "suspended" } }),
      request("Ada login while suspended -> 403", "POST", "/api/auth/login", { body: { email: "{{adaEmail}}", password: "{{adaPassword}}" }, expect: 403 }),
      request("Webmail while suspended -> 409", "GET", "/api/webmail/folders", { token: "ada", expect: 409 }),
      request("Restore company (existing)", "POST", "/api/admin/companies/status", { token: "admin", body: { companyId: "{{companyId}}", status: "active" } }),
      request("Ada login after restore", "POST", "/api/auth/login", { body: { email: "{{adaEmail}}", password: "{{adaPassword}}" } }),
    ]),
    folder("9. Password change and logout", "Old tokens stop working after a password change or logout.", [
      request("Change password - wrong current -> 400", "POST", "/api/auth/change-password", {
        token: "ada",
        body: { currentPassword: "wrong-pass1", newPassword: "{{newPassword}}" },
        expect: 400,
      }),
      request("Change password", "POST", "/api/auth/change-password", {
        token: "ada",
        body: { currentPassword: "{{adaPassword}}", newPassword: "{{newPassword}}" },
        save: [["freshToken", "body.token"]],
      }),
      request("Old token -> 401", "GET", "/api/auth/me", { token: "ada", expect: 401 }),
      request("New token works", "GET", "/api/auth/me", { token: "fresh" }),
      request("Logout", "POST", "/api/auth/logout", { token: "fresh" }),
      request("Token after logout -> 401", "GET", "/api/auth/me", { token: "fresh", expect: 401 }),
      request("Company admin logout everywhere", "POST", "/api/auth/logout", { token: "company", body: { allSessions: true } }),
      request("Company token after logout -> 401", "GET", "/api/company/dashboard", { token: "company", expect: 401 }),
      request("Super admin logout", "POST", "/api/auth/logout", { token: "admin" }),
    ]),
  ],
};

const environment = {
  id: "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a",
  name: "SurfSync Local",
  values: [
    { key: "baseUrl", value: "http://localhost:3000", type: "default", enabled: true },
    { key: "adminEmail", value: "", type: "default", enabled: true },
    { key: "adminPassword", value: "", type: "secret", enabled: true },
  ],
  _postman_variable_scope: "environment",
};

const outDir = path.join(process.cwd(), "postman");
fs.writeFileSync(path.join(outDir, "SurfSync-Panel-APIs.postman_collection.json"), JSON.stringify(collection, null, 2) + "\n");
fs.writeFileSync(path.join(outDir, "SurfSync-Local.postman_environment.json"), JSON.stringify(environment, null, 2) + "\n");
const count = collection.item.reduce((sum, group) => sum + group.item.length, 0);
console.log(`Wrote ${count} requests in ${collection.item.length} folders.`);
