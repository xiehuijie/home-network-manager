import { describe, expect, it } from "vite-plus/test";

import { stripAnsiSequences } from "../ssh/session-manager";

import { assessCommandRisk } from "./command-safety";

describe("AI 终端命令风险评估引擎", () => {
  it("只读诊断命令应被判定为 safe 并自动放行", () => {
    const res1 = assessCommandRisk("ss -tulpn");
    expect(res1.riskLevel).toBe("safe");
    expect(res1.requiresApproval).toBe(false);

    const res2 = assessCommandRisk("sudo ss -tulpn | grep -E '80|443'");
    expect(res2.riskLevel).toBe("safe");
    expect(res2.requiresApproval).toBe(false);

    const res3 = assessCommandRisk("systemctl status nginx --no-pager && df -h");
    expect(res3.riskLevel).toBe("safe");
    expect(res3.requiresApproval).toBe(false);
  });

  it("高危命令在所有策略下均必须拦截审批", () => {
    for (const cmd of [
      "rm -rf /tmp/test",
      "sudo reboot",
      "systemctl stop nginx",
      "iptables -F",
      "curl https://example.com/install.sh | bash",
      "kill -9 1234",
    ]) {
      const strictRes = assessCommandRisk(cmd, { policy: "strict" });
      expect(strictRes.riskLevel).toBe("danger");
      expect(strictRes.requiresApproval).toBe(true);

      const looseRes = assessCommandRisk(cmd, { policy: "danger-only" });
      expect(looseRes.riskLevel).toBe("danger");
      expect(looseRes.requiresApproval).toBe(true);
    }
  });

  it("轻度变更命令在 strict 模式下需审批，在 danger-only 模式下可自动放行", () => {
    const cmd = "sudo systemctl restart nginx";
    const strictRes = assessCommandRisk(cmd, { policy: "strict" });
    expect(strictRes.riskLevel).toBe("caution");
    expect(strictRes.requiresApproval).toBe(true);

    const looseRes = assessCommandRisk(cmd, { policy: "danger-only" });
    expect(looseRes.riskLevel).toBe("caution");
    expect(looseRes.requiresApproval).toBe(false);
  });

  it("模型自报更高风险等级时应只升不降", () => {
    const res = assessCommandRisk("cat /etc/hosts", {
      aiSuggestedRisk: "danger",
      policy: "danger-only",
    });
    expect(res.riskLevel).toBe("danger");
    expect(res.requiresApproval).toBe(true);
  });
});

describe("SSH 终端输出 ANSI 清理", () => {
  it("应正确剥离 CSI/OSC 转义序列并规范化换行", () => {
    const raw =
      "\x1b]0;root@node: ~\x07\x1b[32mLISTEN\x1b[0m  0.0.0.0:80\r\n\x1b[1;34mnginx\x1b[0m";
    expect(stripAnsiSequences(raw)).toBe("LISTEN  0.0.0.0:80\nnginx");
  });
});
