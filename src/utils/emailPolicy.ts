const DEFAULT_ALLOWED_REGISTER_DOMAINS = ["qq.com", "gmail.com"];

export function resolveAllowedDomains(allowedDomains?: string[]): string[] {
  return (allowedDomains === undefined ? DEFAULT_ALLOWED_REGISTER_DOMAINS : allowedDomains)
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
}

export function formatAllowedDomainsHint(
  allowedDomains?: string[],
  unrestrictedFallback = "name@example.com"
): string {
  const domains = resolveAllowedDomains(allowedDomains);
  if (domains.length === 0) {
    return unrestrictedFallback;
  }
  return domains
    .slice(0, 3)
    .map((d) => `name@${d}`)
    .join(" / ");
}

export function formatAllowedDomainsLabel(allowedDomains?: string[]): string {
  const domains = resolveAllowedDomains(allowedDomains);
  if (domains.length === 0) {
    return "";
  }
  return domains.map((d) => `@${d}`).join(" / ");
}

export function isAllowedRegistrationEmail(raw: string, allowedDomains?: string[]): boolean {
  const clean = raw.trim().toLowerCase();
  const at = clean.indexOf("@");
  if (at <= 0 || at !== clean.lastIndexOf("@")) {
    return false;
  }
  const local = clean.slice(0, at);
  const domain = clean.slice(at + 1);
  if (
    local.length > 64 ||
    local.startsWith(".") ||
    local.endsWith(".") ||
    local.includes("..") ||
    !/^[a-z0-9._+-]+$/.test(local)
  ) {
    return false;
  }
  if (
    domain.length < 3 ||
    !domain.includes(".") ||
    domain.startsWith(".") ||
    domain.endsWith(".") ||
    domain.includes("..") ||
    !/^[a-z0-9.-]+$/.test(domain)
  ) {
    return false;
  }
  const effectiveDomains = resolveAllowedDomains(allowedDomains);
  if (effectiveDomains.length === 0) {
    return true;
  }
  return effectiveDomains.includes(domain);
}
