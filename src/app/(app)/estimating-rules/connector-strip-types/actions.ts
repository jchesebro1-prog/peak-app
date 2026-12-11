"use server";

import { revalidatePath } from "next/cache";
import { requirePerm } from "@/lib/session";
import { deleteStripType, saveStripType } from "@/lib/stores/rigging-types";

/** Estimating Rules → Connector strip types (#385). Admin only; the store re-sanitizes and re-checks Active against the live catalog. */
export async function saveStripTypeAction(input: unknown): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const user = await requirePerm("manage_users");
  const r = await saveStripType(input, user.name);
  if (!r.ok) return r;
  revalidatePath("/estimating-rules/connector-strip-types");
  return { ok: true, id: r.type.id };
}

export async function deleteStripTypeAction(id: string): Promise<{ ok: true } | { ok: false; error: string }> {
  await requirePerm("manage_users");
  if (!(await deleteStripType(String(id ?? "")))) return { ok: false, error: "This type no longer exists." };
  revalidatePath("/estimating-rules/connector-strip-types");
  return { ok: true };
}
