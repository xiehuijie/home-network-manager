/**
 * 公网暴露的单管理员面板，初始口令必须避免已知弱值。
 * 这里只做「已知常见值」黑名单，不做复杂度打分。
 */
const KNOWN_WEAK_PASSWORDS: readonly string[] = [
  "change-me-in-production",
  "changeme",
  "change-me",
  "admin",
  "admin123",
  "administrator",
  "password",
  "password1",
  "passw0rd",
  "12345678",
  "123456789",
  "1234567890",
  "qwertyui",
  "qwerty123",
  "11111111",
  "00000000",
  "iloveyou",
  "homelab",
  "home-network",
];

const WEAK_LOOKUP = new Set(KNOWN_WEAK_PASSWORDS);

export function isWeakPassword(password: string | null | undefined): boolean {
  if (!password) {
    return true;
  }
  const normalized = password.trim().toLowerCase();
  if (normalized.length === 0) {
    return true;
  }
  if (normalized.length < 8) {
    return true;
  }
  return WEAK_LOOKUP.has(normalized);
}
