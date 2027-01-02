const withPWA = require("@ducanh2912/next-pwa").default({
  dest: "public",
  disable: true,
});

const output = process.env.NEXT_OUTPUT || undefined;

/** @type {import('next').NextConfig} */
const nextConfig = {
  output,
  reactStrictMode: false,
  assetPrefix: process.env.BASE_PATH || "",
  basePath: process.env.BASE_PATH || "",
  trailingSlash: false,
  publicRuntimeConfig: {
    root: process.env.BASE_PATH || "",
  },
  optimizeFonts: false,
  eslint: {
    ignoreDuringBuilds: true,
  },
  webpack: (config, { webpack, buildId }) => {
    // See https://webpack.js.org/configuration/resolve/#resolvealias
    config.resolve.alias = {
      ...config.resolve.alias,
      sharp$: false,
      "onnxruntime-node$": false,
    };

    const skipLocalVadWasm = process.env.NEXT_SKIP_LOCAL_VAD_WASM === "1";
    if (!skipLocalVadWasm) {
      const CopyPlugin = require("copy-webpack-plugin");
      config.plugins.push(
        new CopyPlugin({
          patterns: [
            {
              from: "./node_modules/onnxruntime-web/dist/ort-wasm*.wasm",
              to: "static/chunks/[name][ext]",
              noErrorOnMissing: true,
            },
            {
              from: "node_modules/@ricky0123/vad-web/dist/vad.worklet.bundle.min.js",
              to: "static/chunks/[name][ext]",
              noErrorOnMissing: true,
            },
            {
              from: "node_modules/@ricky0123/vad-web/dist/*.onnx",
              to: "static/chunks/[name][ext]",
              noErrorOnMissing: true,
            },
          ],
        }),
      );
    }

    config.plugins.push(
      new webpack.DefinePlugin({
        "process.env.NEXT_PUBLIC_CONFIG_BUILD_ID": JSON.stringify(buildId),
      }),
    );

    return config;
  },
};

module.exports = withPWA(nextConfig);
