// Edge-safe NextAuth config: session strategy, pages and the JWT/session
// callbacks that attach the user's role to the token. No node-only imports,
// so it can be bundled into the Edge middleware. The DB-backed providers live
// in lib/auth.ts (node only); lib/auth-edge.ts re-exports just the `auth`
// helper for the middleware.

import type { NextAuthConfig } from "next-auth";

export const authConfig = {
  trustHost: true,
  session: { strategy: "jwt" },
  pages: { signIn: "/login" },
  providers: [],
  callbacks: {
    jwt({ token, user }) {
      if (user) {
        token.role = (user as { role?: string }).role;
        token.sub = user.id || token.sub;
      }
      return token;
    },
    session({ session, token }) {
      if (session.user) {
        (session.user as { role?: string; id?: string }).role = token.role as string;
        (session.user as { id?: string }).id = (token.sub as string) || "";
      }
      return session;
    },
  },
} satisfies NextAuthConfig;
