import { $ } from "bun";

const registry = "http://127.0.0.1:4873/";
const root = import.meta.dir + "/..";
const manifest = await Bun.file(`${root}/package.json`).json();
const baseVersion = manifest.version.split("-")[0];
if (!/^\d+\.\d+\.\d+$/.test(baseVersion)) {
  throw new Error("Expected a semver version in package.json");
}

await $`bun run build`.cwd(root);
const directory = (await $`mktemp -d`.text()).trim();
try {
  manifest.version = `${baseVersion}-dev.${Date.now()}`;
  await Bun.write(`${directory}/package.json`, JSON.stringify(manifest, null, 2) + "\n");
  await $`cp -R ${`${root}/dist`} ${`${directory}/dist`}`;
  await $`cp ${`${root}/README.md`} ${`${root}/LICENSE`} ${directory}`;
  console.log(`Publishing valiql@${manifest.version} to ${registry}`);
  await $`npm pack ${directory} --dry-run --ignore-scripts`.cwd(root);
  await $`npm publish ${directory} --registry=${registry} --tag=dev --ignore-scripts`.cwd(root);
} finally {
  await $`rm -rf ${directory}`;
}
