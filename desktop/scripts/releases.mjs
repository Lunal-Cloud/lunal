/**
 * Where the app's downloads are: a release for each version, and one (`desktop-updates`) whose files say
 * which version is current. Set LUNAL_RELEASES to build an app that updates from somewhere else.
 */
const RELEASES = process.env.LUNAL_RELEASES ?? 'https://github.com/Lunal-Cloud/lunal/releases/download'

/** Followed by the Mac's processor and `.json`. */
export const FEED = `${RELEASES}/desktop-updates/mac-`

/** What the updater reads (Squirrel.Mac's own format). */
export const feedOf = (version, file) =>
  JSON.stringify(
    {
      currentRelease: version,
      releases: [
        {
          version,
          updateTo: { version, name: version, pub_date: new Date().toISOString(), url: `${RELEASES}/desktop-v${version}/${file}` },
        },
      ],
    },
    null,
    2,
  )
