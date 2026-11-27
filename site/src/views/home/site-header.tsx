import type { header as headerData } from '@/data/mocks/home';
import { MorphNavbar } from './morph-navbar';
export type SiteHeaderTone = 'dark' | 'light';
export interface SiteHeaderProps { content: typeof headerData; tone?: SiteHeaderTone }
export const SiteHeader = (_props: SiteHeaderProps) => <header className="h-20 to-phone:h-16"><MorphNavbar /></header>;
