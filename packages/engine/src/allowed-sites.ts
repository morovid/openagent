import { z } from "zod";

/*
 * The sites agents' commands may reach. An entry is a host name, `*.` and a host name for all names
 * below it, or either of them with a port. Without a port, the usual ones for the web apply.
 */

const hostName =
  /^(\*\.)?([a-z0-9_]([a-z0-9_-]*[a-z0-9_])?\.)*[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(:\d{1,5})?$/;

export const Site = z
  .string()
  .trim()
  .toLowerCase()
  .regex(hostName, "Write a site as example.com, *.example.com or example.com:8443");

/** Package registries only. Anything that also takes uploads from strangers is left to projects. */
export const defaultSites = [
  "registry.npmjs.org",
  "registry.yarnpkg.com",
  "nodejs.org",
  "pypi.org",
  "files.pythonhosted.org",
  "index.crates.io",
  "static.crates.io",
  "proxy.golang.org",
  "sum.golang.org",
  "rubygems.org",
  "index.rubygems.org",
];

const webPorts = [80, 443];

export function isAllowed(sites: readonly string[], host: string, port: number): boolean {
  const name = host.toLowerCase().replace(/\.$/, "");
  return sites.some((site) => {
    const [pattern = "", ownPort] = site.split(":");
    if (ownPort ? Number(ownPort) !== port : !webPorts.includes(port)) return false;
    return pattern.startsWith("*.") ? name.endsWith(pattern.slice(1)) : name === pattern;
  });
}
