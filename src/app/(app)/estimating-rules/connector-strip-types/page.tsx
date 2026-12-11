import Link from "next/link";
import { requireUser } from "@/lib/session";
import { can } from "@/lib/team";
import { getMany } from "@/lib/stores/catalog";
import { listStripTypes } from "@/lib/stores/rigging-types";
import { stripTypeSkus } from "@/lib/rigging-config/types";
import type { PartInfo } from "../rigging-ui";
import StripTypesClient from "./strip-types-client";

export const metadata = { title: "Connector strip types — Estimating Rules — Quartzite-6" };
export const dynamic = "force-dynamic";

/** Estimating Rules → Connector strip types (#385): the parts map behind the connector strip configurator. Admin only. */
export default async function StripTypesPage() {
  const user = await requireUser();
  const back = <Link href="/estimating-rules" style={{ fontSize: 12.5, color: "#8c919c", textDecoration: "none" }}>← Estimating rules</Link>;
  if (!can("manage_users", user.roles)) {
    return (
      <div className="pk-content" style={{ maxWidth: 960 }}>
        {back}
        <div style={{ fontSize: 23, fontWeight: 600, letterSpacing: "-0.015em", margin: "6px 0 20px" }}>Connector strip types</div>
        <div className="pk-card" style={{ padding: "48px 24px", textAlign: "center" }}>
          <div style={{ fontSize: 15, fontWeight: 600 }}>Admin access required</div>
          <div style={{ fontSize: 13, color: "#9aa0ab", marginTop: 6, lineHeight: 1.55 }}>Connector strip types decide which catalog parts price a strip, so editing them is limited to admins.</div>
        </div>
      </div>
    );
  }
  const types = await listStripTypes();
  const skus = [...new Set(types.flatMap((t) => stripTypeSkus(t)))];
  const parts: Record<string, PartInfo> = {};
  for (const p of skus.length ? await getMany(skus) : []) parts[p.sku] = { desc: p.desc, cost: p.cost || 0, unit: p.unit || "ea", mfr: p.mfr || "" };
  return (
    <div className="pk-content" style={{ maxWidth: 1000 }}>
      {back}
      <div style={{ fontSize: 23, fontWeight: 600, letterSpacing: "-0.015em", marginTop: 6 }}>Connector strip types</div>
      <div style={{ fontSize: 13.5, color: "#8c919c", margin: "4px 0 18px", lineHeight: 1.5 }}>
        The per-foot part, connectors and bracket for each kind of connector strip — what the connector strip builder buys. Every price comes from these parts in the live catalog.
      </div>
      <StripTypesClient types={types} parts={parts} />
    </div>
  );
}
