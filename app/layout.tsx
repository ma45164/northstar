import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Northstar POS",
  description: "Northstar inventory and point-of-sale workspace",
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <body>
        <noscript>
          <div className="javascript-required-overlay" role="alert">
            <section>
              <h1>JavaScript is required</h1>
              <p>Enable JavaScript for this site in your browser settings, then reload Northstar POS. The POS needs JavaScript to sign in and load store data.</p>
            </section>
          </div>
        </noscript>
        {children}
      </body>
    </html>
  );
}
