// Rå fejltekst fra database, runtime og Node, som aldrig er skrevet til
// brugeren. Bevidste beskeder i routerne er hele sætninger og rammes ikke.
export const TECHNICAL_MESSAGE =
  /failed query|violates|duplicate key|relation "|column "|syntax error|ECONN|ETIMEDOUT|EAI_AGAIN|cannot read propert|is not a function|is not defined|is not iterable|of undefined|of null|TypeError|ReferenceError|internal server error/i;
