/**
 * Made-up customers and orders. Every name, email, phone number and address is
 * fictional (555 numbers, example.com addresses) so the masking demo shows
 * realistic shapes without real people.
 */
export interface Customer {
  /** The id Agent Gate sees as the user's `sub`. Never an email (ADR-1). */
  id: string;
  name: string;
  email: string;
  phone: string;
  /** Demo only: shown on the sign-in page. */
  password: string;
  address: { line1: string; city: string; province: string; postalCode: string };
}

export interface Order {
  id: string;
  customerId: string;
  status: "processing" | "shipped" | "delivered" | "cancelled";
  placedAt: string;
  items: { sku: string; name: string; quantity: number; unitPrice: number }[];
  total: number;
  currency: "CAD";
  shipTo: { name: string; phone: string; line1: string; city: string; province: string; postalCode: string };
  contactEmail: string;
  cancelReason?: string;
}

export const CUSTOMERS: readonly Customer[] = [
  {
    id: "cus_1001",
    name: "Avery Chen",
    email: "avery.chen@example.com",
    phone: "604-555-0142",
    password: "maple-avery",
    address: { line1: "1200 Example St", city: "Vancouver", province: "BC", postalCode: "V6B 1A1" },
  },
  {
    id: "cus_1002",
    name: "Jordan Tremblay",
    email: "jordan.tremblay@example.com",
    phone: "514-555-0199",
    password: "maple-jordan",
    address: { line1: "48 Rue Exemple", city: "Montréal", province: "QC", postalCode: "H2X 1Y4" },
  },
];

const item = (sku: string, name: string, quantity: number, unitPrice: number) => ({ sku, name, quantity, unitPrice });

function order(id: string, c: Customer, status: Order["status"], placedAt: string, items: Order["items"]): Order {
  const total = Math.round(items.reduce((s, i) => s + i.quantity * i.unitPrice, 0) * 100) / 100;
  return {
    id,
    customerId: c.id,
    status,
    placedAt,
    items,
    total,
    currency: "CAD",
    shipTo: { name: c.name, phone: c.phone, ...c.address },
    contactEmail: c.email,
  };
}

/** A fresh copy each time, so tests (and restarts) start from the same state. */
export function seedOrders(): Order[] {
  const [avery, jordan] = CUSTOMERS as [Customer, Customer];
  return [
    order("ord_5001", avery, "delivered", "2026-11-18T17:20:00Z", [item("TEA-01", "Maple black tea, 100 g", 2, 12.5)]),
    order("ord_5002", avery, "shipped", "2026-12-02T21:05:00Z", [item("MUG-02", "Stoneware mug", 1, 24), item("TEA-03", "Chai blend, 100 g", 1, 13)]),
    order("ord_5003", avery, "processing", "2026-12-09T15:45:00Z", [item("KET-01", "Gooseneck kettle", 1, 89)]),
    order("ord_6001", jordan, "processing", "2026-12-08T13:10:00Z", [item("TEA-02", "Earl Grey, 100 g", 3, 11)]),
    order("ord_6002", jordan, "delivered", "2026-10-30T19:30:00Z", [item("SET-01", "Tea tasting set", 1, 45)]),
  ];
}
