import type { ReactNode } from 'react';
import './globals.css';
import { AuthHashHandler } from '@/components/auth-hash-handler.js';

export const metadata = {
  title: 'Duly Noted',
  description: 'Local government meeting transcripts and summaries.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-stone-50 text-stone-900 antialiased">
        <AuthHashHandler />
        {children}
      </body>
    </html>
  );
}
