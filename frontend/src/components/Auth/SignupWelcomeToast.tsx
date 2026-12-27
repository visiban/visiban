import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useToast } from "../../contexts/useToast";
import type { User } from "../../types";
import { SIGNED_UP_PARAM, signupWelcomeToast } from "../../utils/signupWelcome";

/**
 * Raises the welcome toast once after a provider sign-up that needed no Welcome page (#1318), and
 * takes `signed_up` off the URL so a reload or a shared link does not repeat it. Renders nothing.
 * App mounts it only for a signed-in user whose page load came back from a sign-up.
 */
export default function SignupWelcomeToast({ user }: { user: User }) {
  const { notify } = useToast();
  const location = useLocation();
  const navigate = useNavigate();
  const raised = useRef(false);

  useEffect(() => {
    if (raised.current) return;
    raised.current = true;
    notify(signupWelcomeToast(user));
    const params = new URLSearchParams(location.search);
    // Already redirected to a link or an invite: that URL never carried the parameter.
    if (!params.has(SIGNED_UP_PARAM)) return;
    params.delete(SIGNED_UP_PARAM);
    const search = params.toString();
    void navigate(`${location.pathname}${search ? `?${search}` : ""}${location.hash}`, { replace: true, state: location.state });
  }, [user, notify, location, navigate]);

  return null;
}
