import { isIP } from "node:net";

function normalizeHostname(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
}

function ipv6ToBigInt(hostname: string): bigint | undefined {
  let address = hostname.toLowerCase();
  const dottedIpv4 = /(^|:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(address);
  if (dottedIpv4?.[2]) {
    const octets = dottedIpv4[2].split(".").map(Number);
    if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return undefined;
    const high = ((octets[0] ?? 0) << 8) | (octets[1] ?? 0);
    const low = ((octets[2] ?? 0) << 8) | (octets[3] ?? 0);
    address = address.replace(dottedIpv4[2], `${high.toString(16)}:${low.toString(16)}`);
  }
  const sections = address.split("::");
  if (sections.length > 2) return undefined;

  const parseSection = (section: string): string[] => section ? section.split(":") : [];
  const left = parseSection(sections[0] ?? "");
  const right = sections.length === 2 ? parseSection(sections[1] ?? "") : [];
  const missingGroups = 8 - left.length - right.length;
  if ((sections.length === 1 && missingGroups !== 0) || (sections.length === 2 && missingGroups < 1)) {
    return undefined;
  }

  const groups = sections.length === 2
    ? [...left, ...Array.from({ length: missingGroups }, () => "0"), ...right]
    : left;
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return undefined;

  return groups.reduce((value, group) => (value << 16n) | BigInt(`0x${group}`), 0n);
}

/** Returns true only for canonical loopback IPs and localhost special-use names. */
export function isLoopbackHost(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  if (host === "localhost" || host.endsWith(".localhost")) return true;

  const family = isIP(host);
  if (family === 4) return Number(host.split(".")[0]) === 127;
  if (family !== 6) return false;

  const address = ipv6ToBigInt(host);
  if (address === undefined) return false;
  if (address === 1n) return true;

  const ipv4Prefix = address >> 32n;
  const embeddedIpv4FirstOctet = Number((address & 0xffff_ffffn) >> 24n);
  return (ipv4Prefix === 0n || ipv4Prefix === 0xffffn) && embeddedIpv4FirstOctet === 127;
}

/** Treat legacy numeric IPv4 spellings as unsafe too; callers must not trust them as public hosts. */
export function isLoopbackOrLegacyIpv4Host(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  return isLoopbackHost(host) ||
    /^(?:(?:0x[0-9a-f]+|[0-9]+))(?:\.(?:0x[0-9a-f]+|[0-9]+))*$/i.test(host);
}
