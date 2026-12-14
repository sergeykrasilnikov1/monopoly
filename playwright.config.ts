import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:3197";
export default defineConfig({
  testDir: "./e2e",
  workers: 1,
  use: {
    baseURL,
    viewport: { width: 1440, height: 1000 },
    launchOptions: { executablePath: process.env.CHROME_PATH || undefined },
  },
  webServer: {
    command: "node e2e/server.mjs",
    url: baseURL + "/api/auth/me",
    env: { PUBLIC_ORIGIN: baseURL, LLM_CLI_CMD: "", LLM_API_KEY: "", LLM_API_URL: "", GEMINI_API_KEY: "" },
  },
});
