import { randomToken } from '@samecouch/protocol/wire'
import { html } from './http'

// This template only receives fixed text and validated server configuration.
function page(title: string, content: string, nonce?: string) {
  return html(
    `<!doctype html><html lang="en"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>` +
      title +
      `</title>
    <style>
      body{color-scheme:light dark;color:#172e39;background:#fff;font:16px/1.5 system-ui;max-width:30rem;margin:13vh auto;padding:1.5rem}
      h1{font-size:1.35rem;line-height:1.25}a{color:inherit;text-underline-offset:3px}
      nav{display:flex;flex-wrap:wrap;align-items:center;gap:1.25rem;margin-block:1.5rem}
      button{background:#007995;color:#fff;border:0;border-radius:.45rem;padding:.6rem 1rem;cursor:pointer;font:inherit}
      button:disabled{opacity:.6}form button{padding:0;color:inherit;background:transparent;text-decoration:underline;text-underline-offset:3px}
      @media(prefers-color-scheme:dark){body{background:#111f28;color:#e8f5fa}button{background:#68d8ec;color:#062b38}}
    </style></head><body><main><h1>` +
      title +
      '</h1>' +
      content +
      '</main></body></html>',
    200,
    nonce,
  )
}

const retry = '<a href="/v1/sign-in">Sign in with Google</a>'

// Only this page needs script. A fragment-only navigation reuses the document.
// Clear the fragment every time and wait for a click before posting the token.
export function reviewPage() {
  const nonce = randomToken(16)
  return page(
    'Chrome Web Store review',
    `
    <p id="notice">The first Google account to claim this link can sign in from both Chrome profiles. The owner can suspend or remove access.</p>
    <button id="claim" hidden>Continue with Google</button>
    <p>Already enrolled? ` +
      retry +
      `</p>
    <noscript>Enable JavaScript to claim a review invitation.</noscript>
    <script nonce="` +
      nonce +
      `">
      const claim=document.getElementById('claim')
      const notice=document.getElementById('notice')
      const instructions=notice.textContent
      let token
      function readLink(){
        token=location.hash.slice(1)
        history.replaceState(null,'','/review')
        claim.hidden=!/^[\\w-]{43}$/.test(token)
        notice.textContent=claim.hidden?'Open the complete link in the private test instructions.':instructions
      }
      readLink()
      window.addEventListener('hashchange',readLink)
      claim.onclick=async()=>{
        claim.disabled=true
        const submitted=token
        let status
        try{
          const r=await fetch('/review',{method:'POST',body:new URLSearchParams({token}),redirect:'error'})
          status=r.status
        }catch{}
        claim.disabled=false
        if(submitted!==token) return
        if(status===204) {location.replace('/v1/sign-in');return}
        if(status===403){
          notice.textContent='This link is no longer available. If you claimed it, sign in with the same Google account.'
          claim.hidden=true
          return
        }
        notice.textContent='Could not start sign-in. Try again.'
      }
    </script>`,
    nonce,
  )
}

export function invitationRequiredPage() {
  return page(
    'Invitation required',
    '<p>Ask the owner to add your Google email, or use the account they invited.</p>' + retry,
  )
}

export function retryPage() {
  return page(
    'Sign-in didn’t finish',
    '<p>Try again with a Gmail or Google Workspace account.</p>' + retry,
  )
}

export function accountPage(member?: { listing: string; owner: boolean }) {
  if (!member) return page('Signed out of SameCouch', retry)
  const manage = member.owner ? '<a href="/admin">Members</a>' : ''
  return page(
    'Signed in to SameCouch',
    `<p>Return to your video and open SameCouch in the toolbar.</p>
      <nav><a href="https://chromewebstore.google.com/detail/` +
      member.listing +
      '">Install for Chrome</a>' +
      manage +
      `
      <form method="post" action="/account/logout"><button name="action" value="logout">Sign out</button></form></nav>`,
  )
}
