import type { ReactNode } from "react";

import { Pill } from "@/components/ui/pill";
import * as home from "@/data/mocks/home";

import { FooterReveal } from "./home/footer-reveal";
import { SiteFooter } from "./home/site-footer";
import { SiteHeader } from "./home/site-header";

export interface PageShellProps {
  label: string;
  icon: string;
  title: string;
  lead: string;
  children: ReactNode;
}

/** Shell for the plain text pages (/roadmap, /changelog, /contracts): the home page's navbar and
 *  footer around a single reading column. Static: no headers(), no cookies. */
export const PageShell = ({ label, icon, title, lead, children }: PageShellProps) => (
  <FooterReveal footer={<SiteFooter content={home.footer} />}>
    <main id="top" className="isolate w-full bg-page px-page pb-10 to-laptop:px-5">
      <SiteHeader content={home.header} />
      <div className="pt-20 to-laptop:pt-14 to-phone:pt-8">
        <Pill label={label} icon={icon} tone="soft" />
        <h1 className="w-195 pt-6 text-h2 text-ink to-laptop:w-full to-laptop:text-h2-md">{title}</h1>
        <p className="w-155 pt-6 text-body-l text-muted to-phone:w-full">{lead}</p>
      </div>
      <div className="max-w-195 pt-14 to-laptop:pt-10">{children}</div>
    </main>
  </FooterReveal>
);
