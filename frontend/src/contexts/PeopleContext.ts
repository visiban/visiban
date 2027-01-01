import { createContext, useContext } from "react";
import { NO_PEOPLE, type PeopleDirectory } from "../utils/people";

/** The board's people (#1392). Outside a provider every person value reads as "Former member". */
export const PeopleContext = createContext<PeopleDirectory>(NO_PEOPLE);

export function usePeople(): PeopleDirectory {
  return useContext(PeopleContext);
}
