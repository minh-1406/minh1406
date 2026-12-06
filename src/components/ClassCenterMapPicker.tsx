import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Layers, Crosshair, MapPin } from 'lucide-react';

interface ClassCenterMapPickerProps {
  lat: number;
  lng: number;
  radius: number;
  onChange: (lat: number, lng: number) => void;
}

function createDraggableClassIcon() {
  return L.divIcon({
    className: 'custom-draggable-class-pin',
    html: `
      <div style="position:relative;width:36px;height:36px;display:flex;align-items:center;justify-content:center;">
        <span style="position:absolute;inset:0;border-radius:9999px;background:rgba(16,185,129,0.28);animation:ping 2s cubic-bezier(0,0,0.2,1) infinite;"></span>
        <div style="position:relative;width:28px;height:28px;border-radius:9999px;background:#1F3B32;border:3px solid #FFFFFF;box-shadow:0 3px 10px rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center;color:#FFFFFF;font-size:13px;">
          🏫
        </div>
      </div>
    `,
    iconSize: [36, 36],
    iconAnchor: [18, 18],
  });
}

export const ClassCenterMapPicker: React.FC<ClassCenterMapPickerProps> = ({
  lat,
  lng,
  radius,
  onChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const circleRef = useRef<L.Circle | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const [mapLayer, setMapLayer] = useState<'satellite' | 'street'>('satellite');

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
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      {
        maxZoom: 19,
        attribution: '&copy; Esri World Imagery',
      }
    );
    initialTile.addTo(map);
    tileLayerRef.current = initialTile;

    const circle = L.circle([lat, lng], {
      radius: Math.max(10, radius || 80),
      color: '#10B981',
      weight: 2,
      fillColor: '#10B981',
      fillOpacity: 0.16,
      dashArray: '6 4',
    }).addTo(map);
    circleRef.current = circle;

    const marker = L.marker([lat, lng], {
      icon: createDraggableClassIcon(),
      draggable: true,
    }).addTo(map);
    markerRef.current = marker;

    marker.on('dragend', () => {
      const pos = marker.getLatLng();
      circle.setLatLng(pos);
      onChange(pos.lat, pos.lng);
    });

    map.on('click', (e: L.LeafletMouseEvent) => {
      marker.setLatLng(e.latlng);
      circle.setLatLng(e.latlng);
      onChange(e.latlng.lat, e.latlng.lng);
    });

    const resizeTimer = window.setTimeout(() => {
      map.invalidateSize();
    }, 150);

    return () => {
      window.clearTimeout(resizeTimer);
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
      circleRef.current = null;
      tileLayerRef.current = null;
    };
  }, []);

  // Sync external lat/lng/radius changes into existing marker & circle
  useEffect(() => {
    if (!mapRef.current || !markerRef.current || !circleRef.current) return;
    const cur = markerRef.current.getLatLng();
    if (Math.abs(cur.lat - lat) > 1e-7 || Math.abs(cur.lng - lng) > 1e-7) {
      markerRef.current.setLatLng([lat, lng]);
      circleRef.current.setLatLng([lat, lng]);
      mapRef.current.panTo([lat, lng]);
    }
    circleRef.current.setRadius(Math.max(10, radius || 80));
  }, [lat, lng, radius]);

  // Switch tile layer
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

  return (
    <div className="bg-white border border-[#D7DCCB] rounded-xl p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-[#1F3B32]">
          <MapPin className="w-4 h-4 text-[#3E7C6B] shrink-0" />
          <span>
            Bản đồ ghim tâm phòng học (Chạm hoặc kéo ghim 🏫 để chỉnh chính xác vị trí lớp khi sóng GPS trong nhà bị lệch)
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setMapLayer(mapLayer === 'satellite' ? 'street' : 'satellite')}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F7F6F0] hover:bg-[#EAE7DD] text-[#1B241F] text-[11px] font-bold border border-[#D7DCCB] transition-colors cursor-pointer"
          >
            <Layers className="w-3.5 h-3.5 text-[#3E7C6B]" />
            <span>{mapLayer === 'satellite' ? 'Bản đồ đường' : 'Ảnh vệ tinh'}</span>
          </button>
          <button
            type="button"
            onClick={() => mapRef.current?.setView([lat, lng], 18, { animate: true })}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#F7F6F0] hover:bg-[#EAE7DD] text-[#1B241F] text-[11px] font-bold border border-[#D7DCCB] transition-colors cursor-pointer"
          >
            <Crosshair className="w-3.5 h-3.5 text-[#3E7C6B]" />
            <span>Về tâm ghim</span>
          </button>
        </div>
      </div>

      <div className="relative w-full h-[230px] sm:h-[260px] rounded-xl overflow-hidden border border-[#D7DCCB]">
        <div ref={containerRef} className="w-full h-full z-0" />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#5B6A61]">
        <span>
          Tọa độ tâm đang chọn: <b className="font-mono text-[#1F3B32]">{lat.toFixed(6)}, {lng.toFixed(6)}</b> • Vòng xanh: bán kính cho phép <b>{radius}m</b>
        </span>
        <span className="text-[#3E7C6B] font-semibold">
          💡 Mẹo: Bật Ảnh vệ tinh để nhìn rõ mái nhà dãy phòng học và kéo ghim vào đúng giữa phòng
        </span>
      </div>
    </div>
  );
};
