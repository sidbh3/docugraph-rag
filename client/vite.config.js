import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In development the React app (5173) proxies /api to Express (5000),
// so the client code can use relative URLs in every environment.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:5000",
    },
  },
});
