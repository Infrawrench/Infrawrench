/**
 * What a list that cannot be read whole left unread, so a sync does not read those
 * rows as deleted. A row stays if it matches either: its parent, or its parent's parent
 * and so on, is named here, or its id starts with one of the prefixes. Anything else of
 * the type a sync still prunes.
 */
export interface UnreadListPart {
  /** For a list that reads children for only some parents. */
  parentResourceIds?: readonly string[];
  /** For a list with no parents to name, whose rows a whole id prefix cannot vouch for. */
  idPrefixes?: readonly string[];
}
