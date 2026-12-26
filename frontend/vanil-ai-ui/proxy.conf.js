/**
 * Angular dev server proxy for local development.
 *
 * Forwards /api requests from http://localhost:4200 to the local Spring Boot
 * backend (http://127.0.0.1:8080) and attaches X-Vanil-Api-Key server-side
 * from the VANIL_API_KEY environment variable so no secret is ever placed in
 * Angular source code or sent to the browser.
 */
const apiKey = process.env.VANIL_API_KEY || '';

module.exports = [
  {
    context: ['/api'],
    target: 'http://127.0.0.1:8080',
    secure: false,
    changeOrigin: false,
    headers: apiKey ? { 'X-Vanil-Api-Key': apiKey } : {}
  }
];
