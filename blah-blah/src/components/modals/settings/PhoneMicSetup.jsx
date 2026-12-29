import { useEffect, useState } from 'react';
import { AlertCircle, Smartphone } from 'lucide-react';
import { phoneMic, usePhoneMicState } from '../../../services/phoneMic';
import './phone-mic-setup.css';

const REFRESH_MS = 3000;

/**
 * How to connect the phone: a QR code while it is not connected, and whether
 * it is. Shown in Settings > Audio when the phone is the input device; the
 * connection itself lives in hooks/useAudioRecording.js.
 */
export function PhoneMicSetup() {
  const { status, links, error } = usePhoneMicState();
  const [chosen, setChosen] = useState(null);
  const link = links.find((l) => l.address === chosen) || links[0];

  // Joining another Wi-Fi or a hotspot changes the address.
  useEffect(() => {
    const timer = setInterval(() => phoneMic.refreshLinks(), REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

  return (
    <div className="phone-mic-setup">
      {error && (
        <div className="modal-alert-box error">
          <AlertCircle size={14} className="settings-alert-icon" />
          <span className="settings-alert-text">{error}</span>
        </div>
      )}

      {status === 'connected' && (
        <p className="phone-mic-connected">
          <Smartphone size={14} />
          Phone connected. Record from a track's microphone button, or from the phone.
        </p>
      )}

      {status === 'waiting' && links.length === 0 && (
        <p className="hint-text-sm">
          This computer is not on a network. Join your Wi-Fi or the phone's hotspot; the code appears by itself.
        </p>
      )}

      {status === 'waiting' && link && (
        <div className="phone-mic-connect">
          <div className="phone-mic-code">
            <img src={`data:image/svg+xml,${encodeURIComponent(link.qrSvg)}`} alt="QR code for the phone" />
            {links.length > 1 ? (
              <select
                className="modal-text-input settings-select"
                value={link.address}
                onChange={(e) => setChosen(e.target.value)}
                aria-label="Network"
                title="Which of this computer's networks the phone is on"
              >
                {links.map((l) => (
                  <option key={l.address} value={l.address}>{l.network} ({l.address})</option>
                ))}
              </select>
            ) : (
              <span className="hint-text-sm">{link.network} ({link.address})</span>
            )}
          </div>
          <ol>
            <li>Put the phone on the same Wi-Fi as this computer, or connect this computer to the phone's hotspot.</li>
            <li>Scan the code with the phone's camera.</li>
            <li>
              Chrome warns that the connection is not private, because the page comes from this computer and not
              from a website. Tap <strong>Advanced</strong>, then <strong>Proceed</strong>.
            </li>
            <li>Tap <strong>Use this phone's microphone</strong> and allow it.</li>
          </ol>
        </div>
      )}

      {status === 'waiting' && link && (
        <p className="hint-text-sm">
          Page does not open? Windows may be blocking it: allow Petalo in Windows Security &gt; Firewall &gt;
          Allow an app, for private and public networks.
        </p>
      )}
    </div>
  );
}
