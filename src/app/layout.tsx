import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { ConfirmProvider } from "@/components/ConfirmDialog";
import { NavBar } from "@/components/NavBar";
import { ToastHost } from "@/components/ToastHost";
import { TooltipProvider } from "@/components/ui/tooltip";
import { THEME_INIT_SCRIPT } from "@/lib/theme";
import { UnsavedChangesProvider } from "@/lib/unsavedChanges";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Resume Tailor",
  description: "个人简历 tailoring 工具",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="zh-CN"
      className={`${geistSans.variable} ${geistMono.variable} h-dvh overflow-hidden antialiased`}
      suppressHydrationWarning
    >
      <head>
        {/* Applies a saved dark-mode choice before first paint; the class it adds is why <html> suppresses the hydration warning. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="flex h-full flex-col overflow-hidden">
        <TooltipProvider>
          <ConfirmProvider>
            <UnsavedChangesProvider>
              <NavBar />
              <main className="min-h-0 flex-1 overflow-hidden">{children}</main>
            </UnsavedChangesProvider>
          </ConfirmProvider>
        </TooltipProvider>
        <ToastHost />
      </body>
    </html>
  );
}
