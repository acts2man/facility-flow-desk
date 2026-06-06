import React, { createContext, useCallback, useContext, useEffect, useState } from "react";

/** @type {React.Context<{ title: string, setTitle: (value: string) => void }>} */
const MobileTitleContext = createContext({
  title: "",
  setTitle: (_value) => {},
});

export function MobileTitleProvider({ children }) {
  const [title, setTitle] = useState("");
  return (
    <MobileTitleContext.Provider value={{ title, setTitle }}>
      {children}
    </MobileTitleContext.Provider>
  );
}

// Read-only access to the current mobile top-bar title.
export function useMobileTitleValue() {
  return useContext(MobileTitleContext).title;
}

// Set the mobile top-bar title for the current page. Clears on unmount.
// Pages may call this unconditionally; the value is only rendered by the
// mobile shell, so it's a no-op on desktop.
export function useMobileTitle(nextTitle) {
  const { setTitle } = useContext(MobileTitleContext);
  const apply = useCallback(() => {
    setTitle(nextTitle || "");
  }, [setTitle, nextTitle]);

  useEffect(() => {
    apply();
    return () => setTitle("");
  }, [apply, setTitle]);
}
