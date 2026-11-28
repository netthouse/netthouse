const MICRO_SCALE = 1_000_000n;
const DECIMAL_PATTERN = /^(-?)(\d+)(?:\.(\d{1,6}))?$/;

export function decimalToMicros(value: string): bigint {
  const match = DECIMAL_PATTERN.exec(value);
  if (!match) throw new Error("Invalid decimal value");
  const absolute = BigInt(match[2]!) * MICRO_SCALE + BigInt((match[3] ?? "").padEnd(6, "0"));
  return match[1] === "-" ? -absolute : absolute;
}

export function microsToDecimal(value: bigint): string {
  const sign = value < 0n ? "-" : "";
  const absolute = value < 0n ? -value : value;
  return `${sign}${absolute / MICRO_SCALE}.${(absolute % MICRO_SCALE).toString().padStart(6, "0")}`;
}

export function formatDecimal(value: string, locale: string): string {
  const match = DECIMAL_PATTERN.exec(value);
  if (!match) return value;

  const whole = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(BigInt(match[2]!));
  const sign = match[1]
    ? new Intl.NumberFormat(locale).formatToParts(-1).find((part) => part.type === "minusSign")?.value ?? "-"
    : "";
  const decimal = new Intl.NumberFormat(locale).formatToParts(1.1).find((part) => part.type === "decimal")?.value ?? ".";
  const fraction = (match[3] ?? "").padEnd(6, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${sign}${whole}${decimal}${fraction}`;
}
