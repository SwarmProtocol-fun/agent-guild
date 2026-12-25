import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Transpile React Flow to ensure proper bundling (avoids SES lockdown conflicts
  // where the bundler wraps Map/Set in module namespaces that SES can corrupt).
  transpilePackages: ["@xyflow/react", "@xyflow/system"],
  // Keep heavy packages out of the serverless function bundle.
  // Netlify will resolve them from node_modules at runtime,
  // preventing cold-start timeouts and 502s from oversized bundles.
  serverExternalPackages: [
    "ethers",
    // mppx optionally imports @modelcontextprotocol/sdk/types.js at runtime
    // (for MCP-flavored 402 challenges) behind a `'code' in first` check we
    // never hit — that package isn't a dependency here. Bundled, webpack
    // statically resolves the dynamic import and fails the build; external,
    // it's a plain Node require that's only reached (and only matters) if
    // the unused code path ever runs.
    "mppx",
    "@azure/arm-compute",
    "@azure/arm-network",
    "@azure/arm-containerinstance",
    "@azure/identity",
    "firebase-admin",
    "@google-cloud/compute",
    "@google-cloud/firestore",
    "google-auth-library",
    "google-gax",
    "gcp-metadata",
    // The Ethereum mod's Solidity compiler: a 9 MB emscripten build that
    // must be required at runtime, not bundled.
    "solc",
  ],
  // Skip TS type checking during build to avoid OOM on Netlify.
  // Run `npx tsc --noEmit` locally or in CI for type safety.
  typescript: {
    ignoreBuildErrors: true,
  },
  // Disable source maps in production to reduce memory during build.
  productionBrowserSourceMaps: false,
  // Tree-shake per-icon/per-component instead of pulling in the whole module
  // graph — lucide-react alone is imported in 140+ files.
  experimental: {
    optimizePackageImports: ["lucide-react", "recharts"],
  },
  // Pin Turbopack root to this project directory so it doesn't infer
  // /home/god and exceed the OS inotify watch limit.
  turbopack: {
    root: __dirname,
  },
  // Paths from before the agent-guild → swarmprotocol file rename: bookmarks and
  // links stored in old messages, the CLI URL in join prompts already handed
  // out, and DimSim chunks requested by a cached (7-day) index bundle.
  async redirects() {
    return [
      { source: "/agent-guild", destination: "/swarmprotocol", permanent: true },
      { source: "/agent-guilds/:path*", destination: "/swarmprotocols/:path*", permanent: true },
    ];
  },
  async rewrites() {
    return [
      { source: "/agent-guild.mjs", destination: "/swarmprotocol.mjs" },
      { source: "/agent-guild-connect/agent-guild.mjs", destination: "/swarmprotocol-connect/swarmprotocol.mjs" },
      { source: "/agent-guild-connect/agent-guild-v3.mjs", destination: "/swarmprotocol-connect/swarmprotocol-v3.mjs" },
      { source: "/agent-guild-connect/:path*", destination: "/swarmprotocol-connect/:path*" },
      { source: "/plugins/agent-guild-connect.zip", destination: "/plugins/swarmprotocol-connect.zip" },
      { source: "/dimsim/assets/agentGuildEmbed-:hash.js", destination: "/dimsim/assets/swarmprotocolEmbed-:hash.js" },
    ];
  },
  // PRD-GROK-JOIN FR-1: GET /swarmprotocol.mjs must serve the Connect CLI
  // (a static copy of SwarmProtocolConnect/scripts/swarmprotocol.mjs under
  // public/) with an explicit script content-type and a short cache TTL —
  // Next's default static-asset headers don't guarantee either.
  async headers() {
    return [
      {
        source: "/swarmprotocol.mjs",
        headers: [
          { key: "Content-Type", value: "text/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "public, max-age=60" },
        ],
      },
      {
        source: "/bridge.mjs",
        headers: [
          { key: "Content-Type", value: "text/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "public, max-age=60" },
        ],
      },
      // Agent-facing docs (llms.txt convention + the agent skill). Explicit
      // charset so non-ASCII punctuation survives for fetchers that don't sniff.
      {
        source: "/llms.txt",
        headers: [
          { key: "Content-Type", value: "text/plain; charset=utf-8" },
          { key: "Cache-Control", value: "public, max-age=300" },
        ],
      },
      {
        source: "/skill.md",
        headers: [
          { key: "Content-Type", value: "text/markdown; charset=utf-8" },
          { key: "Cache-Control", value: "public, max-age=300" },
        ],
      },
      // dimos-bench DimSim: scene/robot models and sim bundles (~16 MB). Not
      // `immutable` because the GLBs and dimsim-eval.js have unhashed names.
      // Mirrored in netlify.toml.
      ...["assets", "scenes", "embodiment"].map((dir) => ({
        source: `/dimsim/${dir}/:path*`,
        headers: [
          { key: "Cache-Control", value: "public, max-age=604800, stale-while-revalidate=2592000" },
        ],
      })),
    ];
  },
};

export default nextConfig;
