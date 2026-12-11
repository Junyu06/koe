#!/usr/bin/env node

const { buildMacosSwiftBinary } = require("./lib/build-macos-swift-binary");

buildMacosSwiftBinary({
  label: "window-capture",
  sourceName: "macos-window-capture.swift",
  binaryName: "macos-window-capture",
});
