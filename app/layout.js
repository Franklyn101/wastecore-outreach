import './globals.css';
import Toaster from '../components/Toaster';

export const metadata = {
  title: 'NudgeLab — find businesses and email them from your own inbox',
  description: 'Find businesses anywhere, pull their public contact details, and send cold emails from your own email account — with opens, clicks and follow-ups tracked.',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link
          href="https://fonts.googleapis.com/css2?family=Archivo:wght@800;900&family=Space+Grotesk:wght@500;600;700&family=IBM+Plex+Sans:wght@400;500;600&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>{children}<Toaster /></body>
    </html>
  );
}
