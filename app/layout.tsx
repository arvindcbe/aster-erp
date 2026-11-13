import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = { title: 'ForgeFlow | Heat Treatment Operations', description: 'From receiving to release. Heat treatment operations workspace.' };
export default function Layout({children}: {children: React.ReactNode}) { return <html lang="en"><body>{children}</body></html>; }
