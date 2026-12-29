# SoundCloud Batch Downloader

A Firefox sidebar extension that scans a SoundCloud playlist and reports available download options.

## Supported sources

- **SoundCloud** - download tracks when the uploader has enabled downloads.
- **Hypeddit** - can automatically fill email forms and complete Spotify & Instagram gates.
- **Bandcamp** - can automatically find and download tracks whenever possible (both direct and email downloads).
- **Droploud** - can work through supported email, Instagram, SoundCloud, and Droploud follow gate steps.
- **Pumpyoursound** - detect links to this service in the report.

Support depends on the page's gate and may not cover every variation. Third-party websites can change their layouts or requirements.

## Install and use

1. Open Firefox and visit `about:debugging#/runtime/this-firefox`.
2. Choose **Load Temporary Add-on** and select this repository's `manifest.json`.
3. Open a SoundCloud playlist in Firefox.
4. Click the extension's toolbar button to open the sidebar, then choose **Scan playlist**. The scan can continue while another tab or window is active; scrolling through the playlist first is not required.

- **Title** opens the SoundCloud track page.
- **Link** opens a discovered source page.
- **Download** starts the download and displays its progress.

## Settings and report

Open **Settings** in the sidebar and save the name and email you want used for Hypeddit email forms. Submitting an email gate shares that address with the gate provider and artist. If either setting is blank, the extension uses the corresponding `DEFAULT_GATE_NAME` or `DEFAULT_GATE_EMAIL` value in `hypeddit-download-runner.js`.

Droploud uses the saved gate email and comment, defaulting to `batman@gmail.com` and `heart!` when blank. It automatically checks required email consent, opens Instagram links, and completes supported SoundCloud gate steps.

## TODO

- Add support for more gates
	- linksr.io (https://soundcloud.com/jaxonwild/choparezz)
    - valorizd.app (https://soundcloud.com/ader2k/overseas-x-jeans-ader2k)
    - ffm.to (https://soundcloud.com/nightmoderecs/cani)
    - lnk.to (https://soundcloud.com/elmyxmusic/revesaparremix)
    - Dropbox & Google Drive (https://soundcloud.com/xxena_00/elysian-hardcore)
- Fix region locked tracks appearing only as unavailable and not region locked
- Add batch downloads and start/end playlist markers
- Fix on "Finished" pill hover, stuck at loading cursor
- Fix latest playlist scan not being saved on extension close
- Add manual "Downloaded" tickbox to mark existing tracks on disk
- Add import/export playlist scan with download status
- Add hierarchy for tracks with multiple links (Soundcloud direct > Hypeddit > Bandcamp > everything else)
- Fix various bugs that occur when re-running the extension on other playlists