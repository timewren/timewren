function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  }
  catch {
    return false;
  }
}

/**
 * `fetch` til better-auth, der regner et svar uden JSON som en netfejl.
 *
 * Et netværk med loginside eller en proxy svarer gerne 200 med HTML eller intet.
 * better-auth læser et tomt svar som `null`, og det er også serverens svar, når
 * sessionen er væk. Uden skellet blev brugeren logget ud af et dårligt netværk.
 * Serverens fejl må gerne være tomme, men ikke på sessionstjekket: dér svarer den
 * altid JSON, så et tomt 401 eller 403 kommer fra noget undervejs.
 */
export const jsonFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  const text = await response.clone().text();
  const url = input instanceof Request ? input.url : String(input);
  const mayBeEmpty = !response.ok && !url.includes('/get-session');
  if (text.trim() ? !isJson(text) : !mayBeEmpty)
    throw new TypeError('Network request failed');
  return response;
};
