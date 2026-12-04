import NextAuth from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import GoogleProvider from "next-auth/providers/google";
import { authConfig } from "@/lib/auth-config";

const googleEnabled =
  !!process.env.GOOGLE_CLIENT_ID && !!process.env.GOOGLE_CLIENT_SECRET;

export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  providers: [
    CredentialsProvider({
      name: "Credentials",
      credentials: {
        username: { label: "Username", type: "text", placeholder: "admin" },
        password: { label: "Password", type: "password" },
        code: { label: "Authenticator code", type: "text" },
      },
      async authorize(credentials) {
        const { findUserByName, verifyPassword } = await import("@/lib/users");
        const { verifyUserTotp } = await import("@/lib/mfa");
        const raw = credentials as Record<string, unknown> | undefined;
        const username = String(raw?.username ?? raw?.email ?? raw?.name ?? "").trim();
        const password = String(raw?.password ?? "");
        const user = await findUserByName(username);
        if (!user) return null;
        const ok = await verifyPassword(password, user.passwordHash);
        if (!ok) return null;
        // No-op when MFA isn't enabled for this user; required + verified
        // otherwise. Same generic failure as a wrong password either way —
        // don't leak which factor failed.
        const mfaOk = await verifyUserTotp(user.id, String(raw?.code ?? ""));
        if (!mfaOk) return null;
        return {
          id: user.id,
          name: user.name,
          email: user.name + "@eventscale.local",
          role: user.role,
        };
      },
    }),
    ...(googleEnabled
      ? [
          GoogleProvider({
            clientId: process.env.GOOGLE_CLIENT_ID!,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
          }),
        ]
      : []),
  ],
});
