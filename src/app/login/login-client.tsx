"use client";

import dynamic from "next/dynamic";

const LoginForm = dynamic(() => import("./login-form").then((mod) => mod.LoginForm), {
  ssr: false,
  loading: () => (
    <div className="h-80 w-full max-w-md animate-pulse rounded-[28px] bg-white/50 backdrop-blur-md dark:bg-white/10" />
  ),
});

export function LoginClient({
  nextPath,
  passwordConfigured,
}: {
  nextPath: string;
  passwordConfigured: boolean;
}) {
  return <LoginForm nextPath={nextPath} passwordConfigured={passwordConfigured} />;
}
