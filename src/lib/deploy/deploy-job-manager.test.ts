import { afterEach, describe, expect, it } from "vite-plus/test";

import { getDeployJobState, resetDeployJobForTest, startDeployJob } from "./deploy-job-manager";

describe("deploy-job-manager / 后端异步任务状态与防重入", () => {
  afterEach(() => {
    resetDeployJobForTest();
  });

  it("运行中重复触发同一模块任务时不会二次执行 runner，且返回 running 状态", async () => {
    let runCount = 0;
    let resolveRunner!: (val: { ok: boolean; summary: string }) => void;

    const first = startDeployJob("proxy", () => {
      runCount += 1;
      return new Promise<{ ok: boolean; summary: string }>((resolve) => {
        resolveRunner = resolve;
      });
    });

    expect(first.alreadyRunning).toBe(false);
    expect(first.job.status).toBe("running");
    expect(getDeployJobState("proxy").status).toBe("running");

    // 模拟前端刷新页面后再次触发同一任务：后端直接返回当前运行态，不执行第二次
    const second = startDeployJob("proxy", async () => {
      runCount += 1;
      return { ok: true, summary: "should not run" };
    });

    expect(second.alreadyRunning).toBe(true);
    expect(second.job.jobId).toBe(first.job.jobId);
    expect(runCount).toBe(1);

    resolveRunner({ ok: true, summary: "下发完成" });
    await new Promise((r) => setTimeout(r, 20));

    const done = getDeployJobState("proxy");
    expect(done.status).toBe("success");
    expect(done.summary).toBe("下发完成");
    expect(done.finishedAt).toBeTruthy();
  });

  it("任务抛出异常时应自动流转为 error 并记录错误信息", async () => {
    startDeployJob("services:verify", async () => {
      throw new Error("SSH 连接超时");
    });

    await new Promise((r) => setTimeout(r, 20));

    const failed = getDeployJobState("services:verify");
    expect(failed.status).toBe("error");
    expect(failed.error).toBe("SSH 连接超时");
  });
});
