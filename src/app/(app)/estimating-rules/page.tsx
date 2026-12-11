import Link from "next/link";
import { requireUser } from "@/lib/session";
import { can } from "@/lib/team";
import { GROUPS, defaultOf, getRuleStamps, value } from "@/lib/stores/pricing";
import { stampDateTime, stampLine } from "@/lib/pricing-rule-stamps";
import { RulesActions, RulesEditor, type GroupVM, type ItemVM } from "./controls";

export const metadata = { title: "Estimating Rules — Quartzite-6" };

/**
 * Estimating Rules — port of app/Estimating Rules.dc.html. The master registry
 * of every estimating rate & formula (pricing.ts GROUPS). Admin-only, like the
 * prototype, but gated server-side. The current value + default of each rate is
 * read here; editing / reset / export happen through server actions in the
 * client islands (controls.tsx).
 */

const PRINT_CSS = `
@media print {
  .er-noprint { display: none !important; }
}
@media (max-width: 720px) {
  .er-rate { flex-direction: column !important; align-items: stretch !important; gap: 8px !important; }
  .er-rate-ctl { justify-content: flex-start !important; }
}
`;

export default async function EstimatingRulesPage() {
  const user = await requireUser();
  const isAdmin = can("manage_users", user.roles);

  // #381: who last changed each rate (display-only; formatted here so server and browser agree on the time zone).
  const stamps = isAdmin ? await getRuleStamps() : {};
  const groups: GroupVM[] = isAdmin
    ? await Promise.all(
        GROUPS.map(async (g) => ({
          key: g.key,
          label: g.label,
          live: g.live,
          sub: g.sub,
          note: g.note,
          items: await Promise.all(
            g.items.map(async (it): Promise<ItemVM> => {
              if (it.kind === "formula") {
                return { kind: "formula", id: it.id, label: it.label, expr: it.expr };
              }
              const v = await value(it);
              return {
                kind: "rate",
                id: it.id,
                label: it.label,
                unit: it.unit,
                value: v == null ? it.def : v,
                // The EFFECTIVE default (#232): a labor % row's is the stored install %, so it isn't "modified" when that ≠ 18.
                def: (await defaultOf(it)) ?? it.def,
                min: it.min,
                max: it.max,
                step: it.step,
                help: it.help,
                ref: it.ref,
                ...(stamps[it.id] ? { changed: { line: stampLine(stamps[it.id]), title: `Last changed by ${stamps[it.id].byName} · ${stampDateTime(stamps[it.id].at)}` } } : {}),
              };
            })
          ),
        }))
      )
    : [];

  return (
    <div className="pk-content" style={{ maxWidth: 960 }}>
      <style dangerouslySetInnerHTML={{ __html: PRINT_CSS }} />

      {/* header */}
      <div
        className="er-head"
        style={{
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "space-between",
          gap: 16,
          flexWrap: "wrap",
          rowGap: 12,
          marginBottom: 20,
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
            <div style={{ fontSize: 23, fontWeight: 600, letterSpacing: "-0.015em" }}>
              Estimating rules
            </div>
            <span
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: 10,
                fontWeight: 600,
                letterSpacing: ".06em",
                color: "#8a6d1f",
                background: "#fbf3dd",
                border: "1px solid #f0e2bd",
                padding: "3px 9px",
                borderRadius: 6,
              }}
            >
              ADMIN
            </span>
          </div>
          <div style={{ fontSize: 13.5, color: "#8c919c", marginTop: 4 }}>
            Every rate &amp; equation the estimators run on — edit the numbers, export the whole
            set.
          </div>
        </div>
        {isAdmin && (
          <div className="er-noprint">
            <RulesActions />
          </div>
        )}
      </div>

      {!isAdmin ? (
        <div className="pk-card" style={{ padding: "48px 24px", textAlign: "center" }}>
          <div
            style={{
              width: 46,
              height: 46,
              borderRadius: 12,
              background: "#f1f2f5",
              color: "#8c919c",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 22,
              margin: "0 auto 14px",
            }}
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <rect x="3" y="11" width="18" height="11" rx="2" />
              <path d="M7 11V7a5 5 0 0 1 10 0v4" />
            </svg>
          </div>
          <div style={{ fontSize: 15, fontWeight: 600 }}>Admin access required</div>
          <div style={{ fontSize: 13, color: "#9aa0ab", marginTop: 6, lineHeight: 1.55 }}>
            These rates drive every quote, so editing them is limited to admins.
          </div>
        </div>
      ) : (
        <>
          <Link
            href="/estimating-rules/track-series"
            className="pk-card er-noprint"
            style={{ display: "flex", alignItems: "center", gap: 12, padding: "13px 17px", marginBottom: 14, textDecoration: "none", color: "inherit" }}
          >
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 600 }}>Track series</div>
              <div style={{ fontSize: 12.5, color: "#8c919c", marginTop: 2 }}>
                The catalog part for each piece of a track system (track, carriers, clamps, pulleys…) — what the track configurator prices from.
              </div>
            </div>
            <span style={{ fontSize: 13, fontWeight: 600, color: "var(--accent)" }}>Open →</span>
          </Link>
          <Link href="/estimating-rules/pipe-types" className="pk-card er-noprint" style={{ display: "flex", alignItems: "center", gap: 12, padding: "13px 17px", marginBottom: 14, textDecoration: "none", color: "inherit" }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 600 }}>Pipe types</div>
              <div style={{ fontSize: 12.5, color: "#8c919c", marginTop: 2 }}>The stick lengths, splice and clamp for each kind of pipe — what the pipe configurator prices.</div>
            </div>
            <span style={{ fontSize: 13, fontWeight: 600, color: "var(--accent)" }}>Open →</span>
          </Link>
          <Link href="/estimating-rules/lineset-types" className="pk-card er-noprint" style={{ display: "flex", alignItems: "center", gap: 12, padding: "13px 17px", marginBottom: 14, textDecoration: "none", color: "inherit" }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 600 }}>Lineset types</div>
              <div style={{ fontSize: 12.5, color: "#8c919c", marginTop: 2 }}>The cable, hand line, terminations and chain wraps for a counterweight lineset — what the lineset configurator prices.</div>
            </div>
            <span style={{ fontSize: 13, fontWeight: 600, color: "var(--accent)" }}>Open →</span>
          </Link>
          <Link href="/estimating-rules/connector-strip-types" className="pk-card er-noprint" style={{ display: "flex", alignItems: "center", gap: 12, padding: "13px 17px", marginBottom: 14, textDecoration: "none", color: "inherit" }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 600 }}>Connector strip types</div>
              <div style={{ fontSize: 12.5, color: "#8c919c", marginTop: 2 }}>The per-foot part, connectors and bracket for each kind of connector strip — what the connector strip builder buys.</div>
            </div>
            <span style={{ fontSize: 13, fontWeight: 600, color: "var(--accent)" }}>Open →</span>
          </Link>
          <Link
            href="/estimating-rules/curtain-mounts"
            className="pk-card er-noprint"
            style={{ display: "flex", alignItems: "center", gap: 12, padding: "13px 17px", marginBottom: 14, textDecoration: "none", color: "inherit" }}
          >
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 600 }}>Curtain mounts</div>
              <div style={{ fontSize: 12.5, color: "#8c919c", marginTop: 2 }}>
                The hardware each curtain mount uses when a curtain has no track.
              </div>
            </div>
            <span style={{ fontSize: 13, fontWeight: 600, color: "var(--accent)" }}>Open →</span>
          </Link>
          <Link
            href="/estimating-rules/system-categories"
            className="pk-card er-noprint"
            style={{ display: "flex", alignItems: "center", gap: 12, padding: "13px 17px", marginBottom: 14, textDecoration: "none", color: "inherit" }}
          >
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 600 }}>System categories</div>
              <div style={{ fontSize: 12.5, color: "#8c919c", marginTop: 2 }}>
                Typical parts that pre-fill a new system on the Estimator.
              </div>
            </div>
            <span style={{ fontSize: 13, fontWeight: 600, color: "var(--accent)" }}>Open →</span>
          </Link>
          <RulesEditor groups={groups} />
        </>
      )}
    </div>
  );
}
