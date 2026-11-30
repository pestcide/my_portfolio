export const PRIVATE_PHOTOS_PATH = "/photos/private";

export function privatePhotosLogin(search = "") {
  return "/login?" + new URLSearchParams({ returnTo: PRIVATE_PHOTOS_PATH + search });
}

export function loginDestination(returnTo) {
  if (!returnTo || !(returnTo === PRIVATE_PHOTOS_PATH || returnTo.startsWith(PRIVATE_PHOTOS_PATH + "?"))) {
    return "/admin";
  }

  const location = new URL(returnTo, window.location.origin);
  if (location.origin !== window.location.origin || location.pathname !== PRIVATE_PHOTOS_PATH || location.hash) {
    return "/admin";
  }
  const album = location.searchParams.get("album");
  return album ? PRIVATE_PHOTOS_PATH + "?" + new URLSearchParams({ album }) : PRIVATE_PHOTOS_PATH;
}
