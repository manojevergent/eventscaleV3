"use client";

import { useEffect, useState } from "react";
import { signIn } from "next-auth/react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export default function LoginPage() {
  const router = useRouter();
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [hasGoogle, setHasGoogle] = useState(false);

  useEffect(() => {
    fetch("/api/auth/providers")
      .then((r) => r.json())
      .then((p: Record<string, unknown>) => setHasGoogle(!!p.google))
      .catch(() => setHasGoogle(false));
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await signIn("credentials", {
        username,
        password,
        code,
        redirect: false,
      });
      if (res?.error) {
        const detail =
          res.error === "CredentialsSignin"
            ? "Invalid username or password."
            : res.error === "MissingCSRF"
              ? "Login CSRF failed. Open http://127.0.0.1:3000/login (not localhost) and try again."
              : "Sign-in failed (" + res.error + ").";
        setError(detail);
      } else {
        router.push("/dashboard/overview");
        router.refresh();
      }
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  async function handleGoogleLogin() {
    if (!hasGoogle) return;
    signIn("google", { callbackUrl: "/dashboard/overview" });
  }

  return (
    <div className="min-h-screen bg-[#f1f3f4] dark:bg-zinc-950 flex items-center justify-center px-4 font-sans text-slate-800 dark:text-slate-100">
      
      {/* Centered Card with Prominent Back Shadow */}
      <div className="w-full max-w-md bg-white dark:bg-zinc-900 border border-slate-200/80 dark:border-zinc-800 rounded-2xl shadow-2xl overflow-hidden p-8 sm:p-10 space-y-6">
        
        {/* Header with Stunning 3D Isometric Cloud Icon */}
        <div className="text-center space-y-3">
          <div className="mx-auto h-16 w-16 relative flex items-center justify-center filter drop-shadow-xl transform hover:scale-105 transition-transform duration-300">
            <svg viewBox="0 0 64 64" className="w-full h-full" fill="none" xmlns="http://www.w3.org/2000/svg">
              <defs>
                <linearGradient id="cubeTop" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="#60A5FA" />
                  <stop offset="100%" stopColor="#3B82F6" />
                </linearGradient>
                <linearGradient id="cubeLeft" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="#3B82F6" />
                  <stop offset="100%" stopColor="#1D4ED8" />
                </linearGradient>
                <linearGradient id="cubeRight" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="#93C5FD" />
                  <stop offset="100%" stopColor="#2563EB" />
                </linearGradient>
                <linearGradient id="accentGlow" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="#10B981" />
                  <stop offset="100%" stopColor="#059669" />
                </linearGradient>
              </defs>
              {/* Isometric 3D Cubes representation */}
              <g transform="translate(0, 4)">
                {/* Left Cube */}
                <path d="M16 24L32 16L32 32L16 40Z" fill="url(#cubeLeft)" />
                <path d="M32 16L48 24L32 32L16 24Z" fill="url(#cubeTop)" />
                <path d="M32 32L48 24L48 40L32 48Z" fill="url(#cubeRight)" />
                {/* Floating Top Cube */}
                <path d="M32 4L48 12L48 28L32 20Z" fill="url(#cubeLeft)" />
                <path d="M32 4L16 12L32 20Z" fill="url(#cubeTop)" />
                <path d="M48 12L32 20L32 36L48 28Z" fill="url(#cubeRight)" />
              </g>
              {/* Glowing Indicator Node */}
              <circle cx="48" cy="18" r="5" fill="url(#accentGlow)" className="animate-pulse" />
              <circle cx="48" cy="18" r="2" fill="#FFFFFF" />
            </svg>
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">EventScale</h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Cloud Cost & Traffic Intelligence Platform</p>
          </div>
        </div>

        {/* Credentials Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5 text-left">
            <Label htmlFor="username" className="text-xs font-medium text-slate-600 dark:text-slate-400">Username / Local User</Label>
            <Input
              id="username"
              placeholder="admin"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              className="h-10 text-sm"
            />
          </div>
          <div className="space-y-1.5 text-left">
            <Label htmlFor="password" className="text-xs font-medium text-slate-600 dark:text-slate-400">Password</Label>
            <Input
              id="password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              className="h-10 text-sm"
            />
          </div>
          <div className="space-y-1.5 text-left">
            <Label htmlFor="code" className="text-xs font-medium text-slate-600 dark:text-slate-400">Authenticator code (if enabled)</Label>
            <Input
              id="code"
              placeholder="123456"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              autoComplete="one-time-code"
              inputMode="numeric"
              className="h-10 text-sm"
            />
          </div>
          {error ? <p className="text-xs text-red-600 text-center">{error}</p> : null}
          <Button type="submit" className="w-full bg-[#1a73e8] hover:bg-[#1557b0] text-white font-medium h-10 text-sm shadow-md cursor-pointer" disabled={loading}>
            {loading ? "Signing in..." : "Sign In with Credentials"}
          </Button>
        </form>

        {hasGoogle ? (
          <>
            <div className="relative flex py-1 items-center">
              <div className="flex-grow border-t border-slate-200 dark:border-zinc-800"></div>
              <span className="flex-shrink mx-3 text-xs text-slate-400 uppercase tracking-wider">or</span>
              <div className="flex-grow border-t border-slate-200 dark:border-zinc-800"></div>
            </div>
            <Button
              type="button"
              variant="outline"
              className="w-full gap-2 font-medium h-10 text-sm border-slate-300 dark:border-zinc-700 hover:bg-slate-50 dark:hover:bg-zinc-800 shadow-sm cursor-pointer"
              onClick={handleGoogleLogin}
              disabled={loading}
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24">
                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
              </svg>
              Continue with Google
            </Button>
          </>
        ) : null}

        <div className="border-t border-slate-100 dark:border-zinc-800 pt-5 text-center text-xs text-slate-400 space-y-1">
          <p><a className="underline" href="/reset-password">Forgot password</a></p>
          <p>&copy; {new Date().getFullYear()} Evergent Inc.</p>
        </div>
      </div>
    </div>
  );
}
