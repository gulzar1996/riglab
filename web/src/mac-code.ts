// Inverse of macCode in Riglab.swift. Only private IPv4 addresses are valid.
export function macLink(input: string): string | undefined {
  const code = input.trim().toLowerCase();
  if (
    !/^[a-z0-9]{3,5}$/.test(code) ||
    (code.length > 3 && code.startsWith("0"))
  )
    return;
  const index = parseInt(code, 36);
  const block = index >>> 16;
  if (block >= 273) return;
  const prefix =
    block === 0
      ? "192.168"
      : block <= 16
        ? "172." + (15 + block)
        : "10." + (block - 17);
  return `https://${prefix}.${(index >>> 8) & 255}.${index & 255}:8443/mac/`;
}

export function isMacPage(page: URL, link?: string) {
  return (
    page.protocol === "https:" &&
    page.pathname === "/mac/" &&
    (!link || new URL(link).origin === page.origin)
  );
}
