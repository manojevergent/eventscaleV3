import type { Metadata } from "next";
import { Inter } from "next/font/google";
import "./globals.css";
import { Providers } from "@/components/providers";

const inter = Inter({ subsets: ["latin"], variable: "--font-sans" });

export const metadata: Metadata = {
  title: {
    default: "EventScale Intelligence",
    template: "%s · EventScale",
  },
  description: "EventScale Intelligence Platform — cloud cost and traffic analytics",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={inter.className + " " + inter.variable + " min-h-screen bg-background text-foreground"} suppressHydrationWarning>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
