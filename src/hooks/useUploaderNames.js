import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { uploaderNameMap } from "@/lib/uploaderName";

// email -> name for every user, cached for 5 minutes and shared by every
// screen that shows who uploaded a document. If the lookup fails the map is
// empty and the screen falls back to showing the stored value.
export function useUploaderNames() {
  const { data } = useQuery({
    queryKey: ["uploader-names"],
    queryFn: async () => {
      const { data: rows, error } = await supabase
        .from("user_profile")
        .select("email, first_name, last_name");
      if (error) throw error;
      return uploaderNameMap(rows || []);
    },
    staleTime: 5 * 60 * 1000,
  });
  return data || new Map();
}
