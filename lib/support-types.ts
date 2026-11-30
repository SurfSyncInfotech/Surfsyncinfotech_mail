// Shared by the public support form (browser) and lib/support.ts (server). No server imports here.
export const ENQUIRY_TYPES = [
  { value: "sales", label: "Sales enquiry" },
  { value: "technical", label: "Technical support" },
  { value: "dns", label: "Domain and DNS setup" },
  { value: "billing", label: "Billing and payments" },
  { value: "other", label: "Something else" },
] as const;

export type EnquiryType = (typeof ENQUIRY_TYPES)[number]["value"];
