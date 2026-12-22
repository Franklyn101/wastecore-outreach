/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Keep these server-only packages out of the bundler (native/SMTP/node builtins)
  serverExternalPackages: ['nodemailer', 'googleapis'],
};
module.exports = nextConfig;
