"use client";

import { useActionState } from "react";
import { Button } from "@brightweblabs/ui";
import { resetDemo, type ActionResult } from "../app/(ops)/actions";

export function DemoResetButton() {
  const [state, action, pending] = useActionState(resetDemo, { status: "idle" } as ActionResult);
  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      <Button type="submit" variant="outline" size="sm" disabled={pending}>Repor dados demo</Button>
      <span aria-live="polite" className="text-meta text-muted-foreground">{state.status !== "idle" ? state.message : ""}</span>
    </form>
  );
}
