export type Fail2banBannedIp = {
  ip: string;
  jail: string;
  bannedAt?: string;
  expiresAt?: string;
  remainingSeconds?: number;
};

export type Fail2banJailInfo = {
  name: string;
  enabled: boolean;
  currentlyFailed: number;
  totalFailed: number;
  currentlyBanned: number;
  totalBanned: number;
  bannedIps: Fail2banBannedIp[];
  maxretry?: number;
  findtime?: string;
  bantime?: string;
  port?: string;
  logpath?: string;
};

export type Fail2banLogEvent = {
  id: string;
  timestamp: string;
  jail: string;
  action: "Ban" | "Unban" | "Found" | "Restore Ban" | "Other";
  ip: string;
  rawLine: string;
};

export type Fail2banManagedJailConfig = {
  name: string;
  enabled: boolean;
  port?: string;
  maxretry: number;
  findtime: string;
  bantime: string;
  logpath?: string;
};

export type Fail2banSnapshot = {
  collectedAt: string;
  installed: boolean;
  running: boolean;
  version?: string;
  totalCurrentlyBanned: number;
  totalBannedAllTime: number;
  ignoreIps: string[];
  jails: Fail2banJailInfo[];
  managedJails: Fail2banManagedJailConfig[];
  events: Fail2banLogEvent[];
  managedConfigPath: string;
};

export type SaveFail2banConfigInput = {
  ignoreIps: string[];
  jails: Fail2banManagedJailConfig[];
};
