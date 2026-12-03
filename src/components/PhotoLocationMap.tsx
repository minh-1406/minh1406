import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  MapPin,
  Crosshair,
  Layers,
  Copy,
  Check,
  ExternalLink,
  Navigation,
  ShieldCheck,
  AlertTriangle,
} from 'lucide-react';

interface PhotoLocationMapProps {
  lat: number;
  lng: number;
  accuracy?: number | null;
  distance?: number | null;
  classLat?: number | null;
  classLng?: number | null;
  classRadius?: number | null;
  exifLat?: number | null;
  exifLng?: number | null;
  exifAltitude?: number | null;
  exifDistanceToClass?: number | null;
  exifVsDeviceDistance?: number | null;
  captureTime?: string;
  submitTime?: string;
  heightClass?: string;
}

const reverseGeocodeCache = new Map<string, string>();

function createPinIcon(variant: 'bcs' | 'class' | 'exif') {
  if (variant === 'bcs') {
    return L.divIcon({
      className: 'custom-gps-pin-bcs',
      html: `
        <div style="position:relative;width:34px;height:34px;display:flex;align-items:center;justify-content:center;">
          <span style="position:absolute;inset:0;border-radius:9999px;background:rgba(239,68,68,0.28);animation:ping 1.8s cubic-bezier(0,0,0.2,1) infinite;"></span>
          <span style="position:relative;width:24px;height:24px;border-radius:9999px;background:#DC2626;border:3px solid #FFFFFF;box-shadow:0 3px 10px rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center;">
            <span style="width:7px;height:7px;border-radius:9999px;background:#FFFFFF;"></span>
          </span>
        </div>
      `,
      iconSize: [34, 34],
      iconAnchor: [17, 17],
      popupAnchor: [0, -16],
    });
  }

  if (variant === 'exif') {
    return L.divIcon({
      className: 'custom-gps-pin-exif',
      html: `
        <div style="width:28px;height:28px;border-radius:9999px;background:#7C3AED;border:3px solid #FFFFFF;box-shadow:0 3px 10px rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center;color:#FFFFFF;font-size:13px;">
          📷
        </div>
      `,
      iconSize: [28, 28],
      iconAnchor: [14, 14],
      popupAnchor: [0, -14],
    });
  }

  return L.divIcon({
    className: 'custom-gps-pin-class',
    html: `
      <div style="width:26px;height:26px;border-radius:9999px;background:#059669;border:3px solid #FFFFFF;box-shadow:0 2px 8px rgba(0,0,0,0.4);display:flex;align-items:center;justify-content:center;color:#FFFFFF;font-size:12px;font-weight:800;">
        🏫
      </div>
    `,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
    popupAnchor: [0, -14],
  });
}

export const PhotoLocationMap: React.FC<PhotoLocationMapProps> = ({
  lat,
  lng,
  accuracy,
  distance,
  classLat,
  classLng,
  classRadius,
  exifLat,
  exifLng,
  exifAltitude,
  exifDistanceToClass,
  exifVsDeviceDistance,
  captureTime,
  submitTime,
  heightClass = 'h-[260px] sm:h-[320px]',
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);

  const [mapLayer, setMapLayer] = useState<'street' | 'satellite'>('street');
  const [address, setAddress] = useState<string>('');
  const [loadingAddress, setLoadingAddress] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);

  const hasValidClassCenter =
    typeof classLat === 'number' &&
    typeof classLng === 'number' &&
    !isNaN(classLat) &&
    !isNaN(classLng) &&
    (classLat !== 0 || classLng !== 0);

  const hasValidExifGps =
    typeof exifLat === 'number' &&
    typeof exifLng === 'number' &&
    !isNaN(exifLat) &&
    !isNaN(exifLng) &&
    (exifLat !== 0 || exifLng !== 0);

  const isWithinRadius =
    distance != null && classRadius != null && classRadius > 0
      ? distance <= classRadius
      : null;

  // Reverse geocode coordinates to Vietnamese street/ward name via Nominatim OSM
  useEffect(() => {
    const cacheKey = `${lat.toFixed(5)},${lng.toFixed(5)}`;
    const cached = reverseGeocodeCache.get(cacheKey);
    if (cached) {
      setAddress(cached);
      setLoadingAddress(false);
      return;
    }

    const controller = new AbortController();
    setLoadingAddress(true);
    setAddress('');

    fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
        lat
      )}&lon=${encodeURIComponent(lng)}&accept-language=vi&zoom=18`,
      {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
        },
      }
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.display_name) {
          reverseGeocodeCache.set(cacheKey, data.display_name);
          setAddress(data.display_name);
        }
      })
      .catch(() => {
        // Ignore abort / network failures gracefully
      })
      .finally(() => {
        setLoadingAddress(false);
      });

    return () => controller.abort();
  }, [lat, lng]);

  // Initialize Leaflet map and markers
  useEffect(() => {
    if (!containerRef.current) return;

    if (mapRef.current) {
      mapRef.current.remove();
      mapRef.current = null;
    }

    const map = L.map(containerRef.current, {
      center: [lat, lng],
      zoom: 18,
      zoomControl: true,
      attributionControl: true,
    });
    mapRef.current = map;

    const initialTile = L.tileLayer(
      'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
      {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap',
      }
    );
    initialTile.addTo(map);
    tileLayerRef.current = initialTile;

    const boundsPoints: L.LatLngExpression[] = [[lat, lng]];

    // Accuracy radius circle around BCS device check-in point
    if (accuracy && accuracy > 0) {
      L.circle([lat, lng], {
        radius: Math.min(accuracy, 150),
        color: '#EF4444',
        weight: 1.5,
        fillColor: '#EF4444',
        fillOpacity: 0.12,
        dashArray: '4 4',
      }).addTo(map);
    }

    // Class center pin, geofence radius & connector line
    if (hasValidClassCenter && classLat != null && classLng != null) {
      boundsPoints.push([classLat, classLng]);

      if (classRadius && classRadius > 0) {
        L.circle([classLat, classLng], {
          radius: classRadius,
          color: '#10B981',
          weight: 2,
          fillColor: '#10B981',
          fillOpacity: 0.1,
          dashArray: '6 5',
        }).addTo(map);
      }

      const classMarker = L.marker([classLat, classLng], {
        icon: createPinIcon('class'),
      }).addTo(map);
      classMarker.bindPopup(
        `<div style="font-size:12px;line-height:1.45;">
          <strong style="color:#047857;">🏫 Tâm vị trí lớp học</strong><br/>
          <span>Tọa độ: ${classLat.toFixed(6)}, ${classLng.toFixed(6)}</span><br/>
          ${classRadius ? `<span>Bán kính cho phép: <b>${classRadius}m</b></span>` : ''}
        </div>`
      );

      L.polyline(
        [
          [lat, lng],
          [classLat, classLng],
        ],
        {
          color: '#6366F1',
          weight: 2,
          dashArray: '5 5',
          opacity: 0.85,
        }
      ).addTo(map);
    }

    // Embedded EXIF GPS pin from inside the photo file itself (purple camera marker)
    if (hasValidExifGps && exifLat != null && exifLng != null) {
      boundsPoints.push([exifLat, exifLng]);

      const exifMarker = L.marker([exifLat, exifLng], {
        icon: createPinIcon('exif'),
        zIndexOffset: 450,
      }).addTo(map);

      exifMarker.bindPopup(
        `<div style="font-size:12px;line-height:1.45;min-width:195px;">
          <strong style="color:#6D28D9;">📷 GPS nhúng trong EXIF ảnh gốc</strong><br/>
          <span style="font-family:monospace;">${exifLat.toFixed(6)}, ${exifLng.toFixed(6)}</span>
          ${exifAltitude != null ? `<br/><span>Độ cao: <b>${exifAltitude}m</b></span>` : ''}
          ${exifDistanceToClass != null ? `<br/><span>Cách tâm lớp: <b>~${Math.round(exifDistanceToClass)}m</b></span>` : ''}
          ${exifVsDeviceDistance != null ? `<br/><span>Lệch máy BCS lúc gửi: <b>~${Math.round(exifVsDeviceDistance)}m</b></span>` : ''}
        </div>`
      );

      // Draw purple dashed line between photo's EXIF GPS and BCS device GPS when distinct
      if (exifVsDeviceDistance == null || exifVsDeviceDistance > 3) {
        L.polyline(
          [
            [exifLat, exifLng],
            [lat, lng],
          ],
          {
            color: '#7C3AED',
            weight: 2.5,
            dashArray: '4 6',
            opacity: 0.9,
          }
        ).addTo(map);
      }
    }

    // Main BCS check-in location marker (red pulsing pin)
    const bcsMarker = L.marker([lat, lng], {
      icon: createPinIcon('bcs'),
      zIndexOffset: 500,
    }).addTo(map);

    bcsMarker
      .bindPopup(
        `<div style="font-size:12px;line-height:1.45;min-width:190px;">
          <strong style="color:#DC2626;">📍 GPS thiết bị BCS lúc gửi</strong><br/>
          <span style="font-family:monospace;">${lat.toFixed(6)}, ${lng.toFixed(6)}</span>
          ${accuracy ? `<br/><span>Sai số GPS: <b>±${Math.round(accuracy)}m</b></span>` : ''}
          ${distance != null ? `<br/><span>Cách tâm lớp: <b>~${Math.round(distance)}m</b></span>` : ''}
          ${captureTime ? `<br/><span>Giờ chụp: <b>${captureTime}</b></span>` : ''}
          ${submitTime ? `<br/><span>Giờ gửi: <b>${submitTime}</b></span>` : ''}
        </div>`
      )
      .openPopup();

    if (boundsPoints.length > 1) {
      const bounds = L.latLngBounds(boundsPoints);
      map.fitBounds(bounds, { padding: [45, 45], maxZoom: 18 });
    } else {
      map.setView([lat, lng], 18);
    }

    const resizeTimer = window.setTimeout(() => {
      map.invalidateSize();
    }, 180);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && containerRef.current) {
      ro = new ResizeObserver(() => {
        map.invalidateSize();
      });
      ro.observe(containerRef.current);
    }

    return () => {
      window.clearTimeout(resizeTimer);
      ro?.disconnect();
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
    };
  }, [
    lat,
    lng,
    accuracy,
    distance,
    classLat,
    classLng,
    classRadius,
    hasValidClassCenter,
    exifLat,
    exifLng,
    exifAltitude,
    exifDistanceToClass,
    exifVsDeviceDistance,
    hasValidExifGps,
    captureTime,
    submitTime,
  ]);

  // Switch between Street (OSM) and Satellite (Esri) tiles cleanly
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
    }

    const nextTile =
      mapLayer === 'satellite'
        ? L.tileLayer(
            'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
            {
              maxZoom: 19,
              attribution: '&copy; Esri World Imagery',
            }
          )
        : L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '&copy; OpenStreetMap',
          });

    nextTile.addTo(map);
    tileLayerRef.current = nextTile;
  }, [mapLayer]);

  const handleRecenter = () => {
    mapRef.current?.setView([lat, lng], 18, { animate: true });
  };

  const handleCopyCoords = async () => {
    const text = `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard fallback errors
    }
  };

  const googleMapsUrl = `https://www.google.com/maps?q=${lat},${lng}`;
  const osmUrl = `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=18/${lat}/${lng}`;

  return (
    <div className="w-full flex flex-col gap-2.5">
      {/* Top Location Header & Layer Switch */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 text-emerald-300 text-xs font-bold">
          <MapPin className="w-4 h-4 text-red-400 shrink-0" />
          <span>Bản đồ đối chiếu vị trí điểm danh</span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setMapLayer(mapLayer === 'street' ? 'satellite' : 'street')}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white text-[11px] font-bold border border-white/15 transition-colors cursor-pointer"
            title="Chuyển đổi bản đồ đường phố / ảnh vệ tinh"
          >
            <Layers className="w-3.5 h-3.5 text-emerald-300" />
            <span>{mapLayer === 'street' ? 'Ảnh vệ tinh' : 'Bản đồ đường'}</span>
          </button>

          <button
            type="button"
            onClick={handleRecenter}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white text-[11px] font-bold border border-white/15 transition-colors cursor-pointer"
            title="Quay về vị trí chấm đỏ BCS"
          >
            <Crosshair className="w-3.5 h-3.5 text-red-400" />
            <span>Tâm BCS</span>
          </button>
        </div>
      </div>

      {/* Interactive Map Container */}
      <div className={`relative w-full ${heightClass} rounded-xl overflow-hidden border border-white/20 shadow-inner bg-slate-900`}>
        <div ref={containerRef} className="w-full h-full z-0" />
      </div>

      {/* Legend + Address + Coordinates Info Box */}
      <div className="p-2.5 rounded-xl bg-white/8 border border-white/15 text-xs space-y-2 text-slate-100">
        {/* Legend */}
        <div className="flex items-center gap-3 flex-wrap text-[11px] text-slate-300">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-red-500 border border-white inline-block" />
            GPS máy BCS lúc gửi
          </span>
          {hasValidExifGps && (
            <span className="inline-flex items-center gap-1.5 text-violet-200 font-semibold">
              <span className="w-2.5 h-2.5 rounded-full bg-violet-500 border border-white inline-block" />
              GPS nhúng trong EXIF ảnh
            </span>
          )}
          {hasValidClassCenter && (
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 border border-white inline-block" />
              Tâm lớp {classRadius ? `(${classRadius}m)` : ''}
            </span>
          )}
        </div>

        {/* Estimated Street Address */}
        <div className="text-[11px] leading-relaxed text-emerald-100/95 bg-emerald-950/60 border border-emerald-500/30 rounded-lg px-2.5 py-1.5">
          <span className="font-bold text-emerald-300">📍 Khu vực ước tính: </span>
          {loadingAddress ? (
            <span className="italic text-slate-300">Đang tra cứu địa chỉ từ tọa độ GPS...</span>
          ) : address ? (
            <span>{address}</span>
          ) : (
            <span className="font-mono">
              {lat.toFixed(6)}, {lng.toFixed(6)}
            </span>
          )}
        </div>

        {/* Numeric GPS Stats */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap font-mono text-[11px]">
            <span className="px-2 py-0.5 rounded bg-black/40 border border-white/15 text-emerald-300 font-bold">
              {lat.toFixed(6)}, {lng.toFixed(6)}
            </span>
            {accuracy != null && accuracy > 0 && (
              <span className="px-2 py-0.5 rounded bg-black/40 border border-white/15 text-slate-200">
                Sai số ±{Math.round(accuracy)}m
              </span>
            )}
            {distance != null && (
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-sans font-bold border ${
                  isWithinRadius === false
                    ? 'bg-red-500/20 border-red-400/50 text-red-200'
                    : 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                }`}
              >
                {isWithinRadius === false ? (
                  <AlertTriangle className="w-3 h-3" />
                ) : (
                  <ShieldCheck className="w-3 h-3" />
                )}
                Cách lớp ~{Math.round(distance)}m
                {classRadius ? ` / ${classRadius}m` : ''}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={handleCopyCoords}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white text-[11px] font-semibold transition-colors cursor-pointer"
          >
            {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
            <span>{copied ? 'Đã chép' : 'Chép tọa độ'}</span>
          </button>
        </div>

        {/* External Map Deep Links */}
        <div className="flex items-center gap-2 flex-wrap pt-1 border-t border-white/10">
          <a
            href={googleMapsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold transition-colors"
          >
            <Navigation className="w-3.5 h-3.5" />
            <span>Mở vị trí trên Google Maps</span>
            <ExternalLink className="w-3 h-3 opacity-80" />
          </a>

          <a
            href={osmUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-slate-100 text-[11px] font-semibold border border-white/15 transition-colors"
          >
            <MapPin className="w-3.5 h-3.5 text-emerald-300" />
            <span>Mở trên OpenStreetMap</span>
            <ExternalLink className="w-3 h-3 opacity-75" />
          </a>
        </div>
      </div>
    </div>
  );
};
