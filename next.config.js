const IMMUTABLE = [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }]

/** @type {import('next').NextConfig} */
const nextConfig = {
  // The updater builds into a side folder and swaps it in only on success, so a failed build never breaks the running UI
  distDir: process.env.AIM_NEXT_DIST_DIR || '.next',

  // Disable strict mode to prevent double rendering of terminal
  reactStrictMode: false,

  // Optimize barrel imports for better bundle size
  // This prevents loading all 1,500+ lucide icons when only ~50-100 are used
  experimental: {
    optimizePackageImports: ['lucide-react'],
  },

  // Increase memory limits for Linux systems with less RAM
  // This helps prevent OOM crashes during builds
  onDemandEntries: {
    // Keep pages in memory longer (default: 15000ms)
    maxInactiveAge: 60 * 1000,
    // Max pages to keep in memory (default: 5)
    pagesBufferLength: 3,
  },

  // CORS headers for Manager/Worker architecture
  // Workers need to allow cross-origin requests from managers
  // Security handled by Tailscale VPN + firewall (see REMOTE-SESSIONS-ARCHITECTURE.md)
  async headers() {
    return [
      {
        // Apply to all API routes
        source: '/api/:path*',
        headers: [
          // Access-Control-Allow-Origin is set in server.mjs (B044 origin guard)
          { key: 'Access-Control-Allow-Methods', value: 'GET, POST, PUT, DELETE, PATCH, OPTIONS' },
          { key: 'Access-Control-Allow-Headers', value: 'Content-Type, Authorization' },
          { key: 'Access-Control-Allow-Credentials', value: 'true' },
        ],
      },
      // Built-in avatars never change once shipped. Named one by one because
      // public/avatars also holds face-anchors.json and local *_enhanced.png files, which do.
      { source: '/avatars/:file((?:men|women|robots)_\\d{2}\\.png)', headers: IMMUTABLE },
      { source: '/avatars/:size(128|256)/:file((?:men|women|robots)_\\d{2}\\.webp)', headers: IMMUTABLE },
    ]
  },

  // Native Windows (F041): see the tracer note in webpack() below; this covers the second tracing pass
  ...(process.platform === 'win32' && { outputFileTracingExcludes: { '*': ['?:/**'] } }),

  webpack: (config, { isServer }) => {
    // Native Windows (F041): the build's file tracer skips files outside the project by their relative path
    // starting with "..". From a project on another drive than the home folder (D:\ in CI, E:\ on a desktop)
    // the relative path of C:\Users\<you>\.aimaestro\... is absolute, so the tracer globbed the whole home
    // folder: "EPERM scandir C:\Users\<you>\Application Data", or out of memory. Absolute paths on any
    // drive are outside the project, so they are ignored too.
    if (process.platform === 'win32') {
      for (const plugin of config.plugins || []) {
        if (Array.isArray(plugin?.traceIgnores)) plugin.traceIgnores.push('?:/**')
      }
    }

    // Handle native modules only on server side
    if (isServer) {
      config.externals = config.externals || []
      config.externals.push({
        'node-pty': 'commonjs node-pty',
        'cozo-node': 'commonjs cozo-node',
        // Transformers/ONNX load only in the embedding child process (lib/rag/embedding-worker.mjs).
        'onnxruntime-node': 'commonjs onnxruntime-node',
        'sharp': 'commonjs sharp',
        'pg': 'commonjs pg',
        'pg-native': 'commonjs pg-native',
      })
    }

    return config
  },
}

module.exports = nextConfig
