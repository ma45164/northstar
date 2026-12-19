import { networkInterfaces } from "node:os";
import type { NextConfig } from "next";

function isPrivateIPv4(address: string): boolean {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return false;
  }
  return octets[0] === 10 ||
    (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
    (octets[0] === 192 && octets[1] === 168);
}

function getAllowedLanDevOrigins(): string[] {
  return [...new Set(
    Object.values(networkInterfaces())
      .flatMap((interfaces) => interfaces ?? [])
      .filter((networkInterface) =>
        !networkInterface.internal &&
        networkInterface.family === "IPv4" &&
        isPrivateIPv4(networkInterface.address),
      )
      .map((networkInterface) => networkInterface.address),
  )];
}

const nextConfig: NextConfig = {
  output: "standalone",
  reactStrictMode: true,
  allowedDevOrigins: getAllowedLanDevOrigins(),
};

export default nextConfig;
