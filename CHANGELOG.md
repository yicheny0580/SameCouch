# Changelog

## 0.2.6

### Fixes

- Remove the duplicate SameCouch title from the start screen ([9b83cfb6](https://github.com/yicheny0580/SameCouch/commit/9b83cfb6f92d3060654af72300d51c7209cb9eb4))
- Let guests start the room from the video's Play button ([6ef98e31](https://github.com/yicheny0580/SameCouch/commit/6ef98e314e47c99a8400cb8a31f104026718d2b1))

## 0.2.5

### Fixes

- Avoid repeated sign-in checks when reopening SameCouch ([7e3d62ee](https://github.com/yicheny0580/SameCouch/commit/7e3d62ee7db34abb582d03062909e1ca2376e6b2))

## 0.2.4

### Features

- Exit all rooms in one click and close idle sessions ([45bb1268](https://github.com/yicheny0580/SameCouch/commit/45bb1268d2d236bd6139fb66dc59a16304ca0afd))

### Fixes

- Bring viewers back in sync after a late ad marker ([824df5c9](https://github.com/yicheny0580/SameCouch/commit/824df5c93416f35f0692a199ed0e659a3b844dc2))
- Verify the live merge ref with the current GitHub API ([fe4db770](https://github.com/yicheny0580/SameCouch/commit/fe4db77035d6f3f975417164b34467c93e5c6604))
- Toggle the toolbar, show the installed version and skip hidden frames ([341388c9](https://github.com/yicheny0580/SameCouch/commit/341388c9fbd3d6b320cb4198b82d7a59cd523634))

### Maintenance

- Split browser checks and bound playback setup time ([06bc8085](https://github.com/yicheny0580/SameCouch/commit/06bc808527abdc21ea49af3e788e0fa3f602f3ba))
- Preview or ship an exact version from verified main ([167ef0fe](https://github.com/yicheny0580/SameCouch/commit/167ef0fe8af8efeda0e5f68d85eba3fb537fe8ef))
- Balance playback checks and run the release gate without dependencies ([0304cbf5](https://github.com/yicheny0580/SameCouch/commit/0304cbf559ce1ba766b50a8c3834bf21aaba2b19))
- Catch interruptions on exit and automate the footprint comparison ([ef08ea2b](https://github.com/yicheny0580/SameCouch/commit/ef08ea2b1ddf21fe68de1582c76df21a2a2a6c5b))

## 0.2.3

### Fixes

- Resume a guest promptly when only the host controls playback ([9b5d8c11](https://github.com/yicheny0580/SameCouch/commit/9b5d8c113483854955d722094b82d59473d72d9d))

### Maintenance

- Submit a verified version and publish on approval ([2940e2d4](https://github.com/yicheny0580/SameCouch/commit/2940e2d4e550cd5dff1d9dd70dd3f54b5521f4ce))
- Wait for Google to finish processing a release upload ([87b79072](https://github.com/yicheny0580/SameCouch/commit/87b7907239496d363a647e913de5a4880b37ceab))

## 0.2.2

### Fixes

- Keep members signed in for up to 180 days ([ab3aa6cf](https://github.com/yicheny0580/SameCouch/commit/ab3aa6cf5bd831f5df135d14640d99b7f6bebc9f))
- Start a room without a toolbar retry and remember sites on request ([174f0727](https://github.com/yicheny0580/SameCouch/commit/174f072708c125c581c845feca1f52290edcb4eb))

## 0.2.1

### Fixes

- Keep keyboard focus when switching tabs in Choose video ([18755729](https://github.com/yicheny0580/SameCouch/commit/187557297bc95a6914dcbf173545fd0787532de5))
- Keep paused frames still and clarify video choices ([13e4ef31](https://github.com/yicheny0580/SameCouch/commit/13e4ef3127e741d5fb31e4d0673c12f7e0d585d5))
- Ease off during slow playback and refresh the panel colors ([16005f9e](https://github.com/yicheny0580/SameCouch/commit/16005f9eef39187c0cc69ff786faa1ca1788af58))
- Keep the first video choice through a page reload ([d5f2ac57](https://github.com/yicheny0580/SameCouch/commit/d5f2ac5769ac58566fd50eef30637ab3a97c7b12))

## 0.2.0

### Features

- Manage invite-only Google sign-in and reviewer access ([c33ef58e](https://github.com/yicheny0580/SameCouch/commit/c33ef58e3f1c589fbd00dfbde85ae0e1ce804b90))
- Let guests follow videos the host shares ([9a0779f8](https://github.com/yicheny0580/SameCouch/commit/9a0779f8e7c65ac6bf20e0256b19c846ec2464e2))

### Fixes

- Clear closed videos and choose which tab or player to sync ([951bc991](https://github.com/yicheny0580/SameCouch/commit/951bc9912c945bb77958376c40ff686d96bc34a2))
- Keep video choices available while previewing an episode ([4eeade0e](https://github.com/yicheny0580/SameCouch/commit/4eeade0eff84fe2c56594b371670a8cb8a6b50df))
- Preserve play and pause clicks during sync ([cb55ea23](https://github.com/yicheny0580/SameCouch/commit/cb55ea230d2210cbf9b982935e4ab39585344172))
- Keep a shared video opening while its player loads ([390d9947](https://github.com/yicheny0580/SameCouch/commit/390d99470ba330c2badcf3c34dd4c48a5aa7eebf))

### Maintenance

- Distinguish page access failures from playback failures ([cdfa05d5](https://github.com/yicheny0580/SameCouch/commit/cdfa05d5f7d5e14a5b909acfd21520fa32c661f3))
- Verify a reviewer can join with two clean Chrome profiles ([e79ddd8c](https://github.com/yicheny0580/SameCouch/commit/e79ddd8c5ff5352ed7806689b575f4a9d215e473))
- Guide new viewers, contributors and operators through SameCouch ([f621e621](https://github.com/yicheny0580/SameCouch/commit/f621e6215222443177491289a4e3a2ee63169ee0))
- Distinguish browser sign-in from real player test results ([faaea520](https://github.com/yicheny0580/SameCouch/commit/faaea520f0a4b25bbc051010a3fb5948e2091f95))
- Explain how the video picker and Follow host use browser data ([cf45c80c](https://github.com/yicheny0580/SameCouch/commit/cf45c80c03ab93ad2bb44c612c8d0af005761cf7))

## 0.1.4

### Features

- Ship verified GitHub releases from protected main ([d66546f1](https://github.com/yicheny0580/SameCouch/commit/d66546f1c0327ddedc8a4f3a424046051158aaf5))

### Fixes

- Resume on the correct movie frame after staggered ads ([c741a73e](https://github.com/yicheny0580/SameCouch/commit/c741a73ec74341c7aa8cb1a29efd6f591de3accd))

### Maintenance

- Verify release downloads before optional staged review ([2318d961](https://github.com/yicheny0580/SameCouch/commit/2318d961a36295edde8a9ff72a5155b571ee113b))

### Changes

- Build SameCouch 0.1.1 with encrypted rooms, a Chromium extension and playback tests ([ab86e392](https://github.com/yicheny0580/SameCouch/commit/ab86e392eb92fe1b127e87e4b005baad82ff4350))
- Keep Chromium sandboxed on hosted Ubuntu and omit room secrets from test diffs ([8d5df55f](https://github.com/yicheny0580/SameCouch/commit/8d5df55f95ca81988496d22b26e3a413feb55364))
- Deploy verified main changes to Cloudflare and check the production endpoints ([f240d59e](https://github.com/yicheny0580/SameCouch/commit/f240d59e0258efa40e3c75d9fca4758cda9b1cbe))
- Reconcile detached players on reconnect and exercise room expiry for 0.1.2 ([71ed1df3](https://github.com/yicheny0580/SameCouch/commit/71ed1df324698ae7b943806b1baa44858ecd1188))
- Lint Actions workflows and keep extension-only releases off the room relay ([790fef30](https://github.com/yicheny0580/SameCouch/commit/790fef30f14fcb5fc0ca9cadcb8b9cd640597dd0))
- Record hosted deployment, real-time room expiry and offline reconnect results ([441be82c](https://github.com/yicheny0580/SameCouch/commit/441be82c9bd4dee6313659925d902daa545d3d3b))
- Apply reviewed Playwright, Sharp and Workers types updates from Dependabot ([b404395f](https://github.com/yicheny0580/SameCouch/commit/b404395f49c2e53b63b450f8716c210daf72be51))
- Require verified beta membership for hosted room and pairing traffic ([387143b2](https://github.com/yicheny0580/SameCouch/commit/387143b2955952f7be844b711cde97bfad0d654c))
- Settle held frames promptly and recover late resumes without extra jumps ([da93c635](https://github.com/yicheny0580/SameCouch/commit/da93c63506dacfc7469719f714b2173b868e257c))
- Check Access routing before releases and exercise membership in workerd ([49cbae2e](https://github.com/yicheny0580/SameCouch/commit/49cbae2ee82035fe2a981c762e4a388071e9076d))
- Guide beta sign-in, preserve invitations and bound disconnected recovery in 0.1.3 ([4cf58bbe](https://github.com/yicheny0580/SameCouch/commit/4cf58bbedb320182485da7a7de2eb6fbb92f7bcd))
- Guard signed-out invites in Chrome CI and record beta playback results ([d5145851](https://github.com/yicheny0580/SameCouch/commit/d51458519df272d921c76b5fb8a64b57f468f910))
