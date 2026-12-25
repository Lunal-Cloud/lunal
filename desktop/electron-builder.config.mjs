import { flipFuses, FuseV1Options, FuseVersion } from '@electron/fuses'

/** @type {import('electron-builder').Configuration} */
export default {
  appId: 'cloud.lunal.desktop',
  productName: 'Lunal',
  copyright: 'Lunal',
  directories: { output: 'release', buildResources: 'build' },
  // Main and preload are bundled, so there's no node_modules to ship.
  files: ['dist/**', 'package.json', '!node_modules'],
  electronLanguages: ['en'],
  npmRebuild: false,
  protocols: [{ name: 'Lunal', schemes: ['lunal-desktop'] }],
  mac: {
    category: 'public.app-category.developer-tools',
    icon: 'build/icon.png',
    target: [
      { target: 'dmg', arch: ['arm64', 'x64'] },
      { target: 'zip', arch: ['arm64', 'x64'] },
    ],
    hardenedRuntime: true,
    darkModeSupport: true,
  },
  // Turns off ways to run other code as Lunal (and reach its session). Before signing, which seals them.
  afterPack: async ({ appOutDir, packager }) => {
    await flipFuses(`${appOutDir}/${packager.appInfo.productFilename}.app`, {
      version: FuseVersion.V1,
      resetAdHocDarwinSignature: true,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
    })
  },
}
