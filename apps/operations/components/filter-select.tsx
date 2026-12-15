"use client";

import { useState } from "react";
import { SelectControl, type SelectControlOption } from "@brightweblabs/ui";

/**
 * GET-form filter built on the shared selector primitive. The submitted value
 * lives in a hidden input so "all" submits as an empty string rather than the
 * primitive's internal sentinel.
 */
export function FilterSelect({
  id,
  name,
  label,
  defaultValue,
  options,
}: {
  id: string;
  name: string;
  label: string;
  defaultValue: string;
  options: readonly SelectControlOption[];
}) {
  const [value, setValue] = useState(defaultValue);
  return (
    <div className="flex flex-col gap-1 text-label text-muted-foreground">
      <span id={`${id}-label`}>{label}</span>
      <SelectControl id={id} aria-label={label} value={value} options={options} onValueChange={setValue} className="h-9 min-w-36" />
      <input type="hidden" name={name} value={value} />
    </div>
  );
}
