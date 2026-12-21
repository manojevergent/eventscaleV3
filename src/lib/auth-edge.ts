// Edge-safe NextAuth instance for the middleware. Re-uses the shared config
// (callbacks, pages, session strategy) but MUST NOT import node-only providers
// or DB clients — those live in lib/auth.ts (server runtime). The middleware
// only needs session/JWT verification, so this stays bundleable for the edge.

import NextAuth from "next-auth";
import { authConfig } from "@/lib/auth-config";

export const { auth } = NextAuth(authConfig);
