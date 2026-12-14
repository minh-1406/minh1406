/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Header } from './components/Header';
import { TeacherView } from './components/TeacherView';
import { TeacherLockScreen } from './components/TeacherLockScreen';
import { AdminView } from './components/AdminView';
import { AdminLockScreen } from './components/AdminLockScreen';
import { UnionLockScreen } from './components/UnionLockScreen';
import { StudentView } from './components/StudentView';
import { LightboxModal } from './components/LightboxModal';
import { UserGuideModal } from './components/UserGuideModal';
import { RoleLinksModal } from './components/RoleLinksModal';
import { UserRole, TeacherAuthState, AdminAuthState, UnionAuthState } from './types';
import {
  initializeSampleDataIfEmpty,
  getLopList,
  getSchoolId,
  buildSchoolUrl,
} from './utils/storage';
import {
  subscribeAllSchoolData,
  syncStudentBootstrap,
  syncSchoolSecuritySettings,
  syncClassIndexList,
  syncFetchClassPin,
  syncTeacherClassContext,
} from './utils/firestoreSync';

function getUrlRoleParam(): UserRole | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const r = params.get('role')?.trim().toLowerCase();
  if (r === 'student' || r === 'teacher' || r === 'admin' || r === 'union') {
    return r as UserRole;
  }
  return null;
}

function getUrlLopParam(): string {
  if (typeof window === 'undefined') return '';
  const params = new URLSearchParams(window.location.search);
  return params.get('lop')?.trim() || '';
}

export default function App() {
  const [lockedRole] = useState<UserRole | null>(() => getUrlRoleParam());
  const [lockedLop] = useState<string>(() => getUrlLopParam());
  const [role, setRole] = useState<UserRole>(() => getUrlRoleParam() || 'student');
  const [selectedLop, setSelectedLop] = useState<string>(() => getUrlLopParam());
  const [lightboxSrc, setLightboxSrc] = useState<any>(null);
  const [showGuideModal, setShowGuideModal] = useState<boolean>(false);
  const [showRoleLinksModal, setShowRoleLinksModal] = useState<boolean>(false);
  const [currentSchoolId, setCurrentSchoolId] = useState<string>(() => getSchoolId());

  // Teacher Authentication state
  const [teacherAuth, setTeacherAuth] = useState<TeacherAuthState>(() => {
    try {
      const saved = sessionStorage.getItem('teacher_auth_session');
      if (saved) return JSON.parse(saved);
    } catch (e) {
      // Ignore
    }
    return {
      isAuthenticated: false,
      activeClass: '',
      isMaster: false,
    };
  });

  // System Admin Authentication state
  const [adminAuth, setAdminAuth] = useState<AdminAuthState>(() => {
    try {
      const saved = sessionStorage.getItem('admin_auth_session');
      if (saved) return JSON.parse(saved);
    } catch (e) {
      // Ignore
    }
    return {
      isAuthenticated: false,
    };
  });

  // Union Authentication state
  const [unionAuth, setUnionAuth] = useState<UnionAuthState>(() => {
    try {
      const saved = sessionStorage.getItem('union_auth_session');
      if (saved) return JSON.parse(saved);
    } catch (e) {
      // Ignore
    }
    return {
      isAuthenticated: false,
    };
  });

  // Save teacher auth state to session storage
  const updateTeacherAuth = (newAuth: TeacherAuthState) => {
    setTeacherAuth(newAuth);
    try {
      sessionStorage.setItem('teacher_auth_session', JSON.stringify(newAuth));
    } catch (e) {
      // Ignore
    }
  };

  // Save admin auth state to session storage
  const updateAdminAuth = (newAuth: AdminAuthState) => {
    setAdminAuth(newAuth);
    try {
      sessionStorage.setItem('admin_auth_session', JSON.stringify(newAuth));
    } catch (e) {
      // Ignore
    }
  };

  // Save union auth state to session storage
  const updateUnionAuth = (newAuth: UnionAuthState) => {
    setUnionAuth(newAuth);
    try {
      sessionStorage.setItem('union_auth_session', JSON.stringify(newAuth));
    } catch (e) {
      // Ignore
    }
  };

  useEffect(() => {
    try {
      const url = new URL(window.location.href);
      const querySchool = url.searchParams.get('school');
      const activeId = getSchoolId();
      const missingSchoolPath =
        activeId !== 'default' && !/^\/s\/[^/]+/i.test(url.pathname);
      if (querySchool || missingSchoolPath) {
        const nextUrl = buildSchoolUrl(activeId, {
          role: url.searchParams.get('role') || undefined,
          lop: url.searchParams.get('lop') || undefined,
        });
        window.history.replaceState({}, '', nextUrl);
      }
    } catch {
      // Ignore URL replace errors
    }

    const checkSchoolChange = () => {
      const latestId = getSchoolId();
      setCurrentSchoolId((prev) => (prev !== latestId ? latestId : prev));
    };
    window.addEventListener('app_storage_updated', checkSchoolChange);
    window.addEventListener('storage', checkSchoolChange);
    window.addEventListener('popstate', checkSchoolChange);
    return () => {
      window.removeEventListener('app_storage_updated', checkSchoolChange);
      window.removeEventListener('storage', checkSchoolChange);
      window.removeEventListener('popstate', checkSchoolChange);
    };
  }, []);

  useEffect(() => {
    initializeSampleDataIfEmpty();
    const urlLop = getUrlLopParam();
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;

    const applyInitialClassSelection = () => {
      const classes = getLopList();
      if (urlLop) {
        const matched = classes.find((l) => l.toLowerCase() === urlLop.toLowerCase());
        setSelectedLop(matched || urlLop);
      } else if (classes.length > 0) {
        setSelectedLop((prev) => (prev && classes.includes(prev) ? prev : classes[0]));
      } else {
        setSelectedLop('');
      }
    };

    const runSyncForCurrentRole = () => {
      if (cancelled) return;
      if (role === 'student') {
        // Lightweight student sync (~5 reads total, zero whole-school listeners)
        syncStudentBootstrap(urlLop || selectedLop).then(() => {
          if (!cancelled) applyInitialClassSelection();
        });
      } else if (role === 'teacher') {
        const hasMatchingTeacherSession =
          teacherAuth.isAuthenticated &&
          (!urlLop ||
            (teacherAuth.activeClass || '').trim().toLowerCase() === urlLop.toLowerCase());

        if (hasMatchingTeacherSession) {
          const targetClass = urlLop || teacherAuth.activeClass || selectedLop;
          syncTeacherClassContext(targetClass, false, { skipTodayAttendance: true }).then(() => {
            if (!cancelled) applyInitialClassSelection();
          });
        } else {
          Promise.all([
            syncSchoolSecuritySettings(),
            syncClassIndexList().then((classes) => {
              const first = urlLop
                ? classes.find((l) => l.toLowerCase() === urlLop.toLowerCase()) || urlLop
                : classes[0] || '';
              if (first) return syncFetchClassPin(first);
            }),
          ]).then(() => {
            if (!cancelled) applyInitialClassSelection();
          });
        }
      } else if (role === 'admin' || role === 'union') {
        const isUnlocked = role === 'admin' ? adminAuth.isAuthenticated : unionAuth.isAuthenticated;
        if (!isUnlocked) {
          syncSchoolSecuritySettings().then(() => {
            if (!cancelled) applyInitialClassSelection();
          });
        }
      }
    };

    if (role === 'admin' || role === 'union') {
      const isUnlocked = role === 'admin' ? adminAuth.isAuthenticated : unionAuth.isAuthenticated;
      if (isUnlocked) {
        applyInitialClassSelection();
        unsubscribe = subscribeAllSchoolData(() => {
          if (!cancelled) {
            const classes = getLopList();
            if (urlLop) {
              const matched = classes.find((l) => l.toLowerCase() === urlLop.toLowerCase());
              setSelectedLop(matched || urlLop);
            } else if (classes.length > 0) {
              setSelectedLop((prev) => (prev && classes.includes(prev) ? prev : classes[0]));
            } else {
              setSelectedLop('');
            }
          }
        });
      } else {
        runSyncForCurrentRole();
      }
    } else {
      runSyncForCurrentRole();
    }

    let lastResumeSyncAt = Date.now();
    const handleResumeSync = () => {
      if (document.visibilityState === 'visible') {
        const now = Date.now();
        if (now - lastResumeSyncAt < 60_000) return;
        lastResumeSyncAt = now;
        runSyncForCurrentRole();
      }
    };
    const handleOnlineSync = () => {
      lastResumeSyncAt = Date.now();
      runSyncForCurrentRole();
    };
    window.addEventListener('visibilitychange', handleResumeSync);
    window.addEventListener('pageshow', handleResumeSync);
    window.addEventListener('online', handleOnlineSync);

    return () => {
      cancelled = true;
      window.removeEventListener('visibilitychange', handleResumeSync);
      window.removeEventListener('pageshow', handleResumeSync);
      window.removeEventListener('online', handleOnlineSync);
      if (unsubscribe) unsubscribe();
    };
  }, [
    currentSchoolId,
    role,
    teacherAuth.isAuthenticated,
    teacherAuth.activeClass,
    adminAuth.isAuthenticated,
    unionAuth.isAuthenticated,
  ]);

  // Handle successful teacher login
  const handleTeacherAuthSuccess = (lop: string, isMaster: boolean) => {
    updateTeacherAuth({
      isAuthenticated: true,
      activeClass: lop,
      isMaster: isMaster,
    });
    if (lop) {
      setSelectedLop(lop);
    }
    setRole('teacher');
  };

  // When teacher creates a new class in teacher view
  const handleClassCreated = (newLop: string) => {
    updateTeacherAuth({
      isAuthenticated: true,
      activeClass: newLop,
      isMaster: teacherAuth.isMaster,
    });
    setSelectedLop(newLop);
  };

  // Lock teacher session
  const handleLockTeacher = () => {
    updateTeacherAuth({
      isAuthenticated: false,
      activeClass: '',
      isMaster: false,
    });
    if (!lockedRole) {
      setRole('student');
    }
  };

  // Handle successful admin login
  const handleAdminAuthSuccess = () => {
    updateAdminAuth({
      isAuthenticated: true,
    });
    setRole('admin');
  };

  // Lock admin session
  const handleLockAdmin = () => {
    updateAdminAuth({
      isAuthenticated: false,
    });
    if (!lockedRole) {
      setRole('student');
    }
  };

  // Handle successful union login
  const handleUnionAuthSuccess = () => {
    updateUnionAuth({
      isAuthenticated: true,
    });
    setRole('union');
  };

  // Lock union session
  const handleLockUnion = () => {
    updateUnionAuth({
      isAuthenticated: false,
    });
    if (!lockedRole) {
      setRole('student');
    }
  };

  const isTeacherUnlockedForCurrent =
    teacherAuth.isAuthenticated &&
    Boolean(teacherAuth.activeClass || selectedLop) &&
    (!lockedLop ||
      (teacherAuth.activeClass || '').trim().toLowerCase() === lockedLop.trim().toLowerCase());

  const activeTeacherLop = lockedLop
    ? selectedLop || lockedLop
    : teacherAuth.activeClass || selectedLop;

  return (
    <div className="min-h-screen bg-[#EEF1E7] text-[#1B241F] py-7 px-4 sm:px-6">
      <div id="mainContainer" className="max-w-4xl mx-auto">
        {/* Top Header */}
        <Header
          role={role}
          setRole={setRole}
          lockedRole={lockedRole}
          lockedLop={lockedLop}
          currentLop={role === 'teacher' ? activeTeacherLop : role === 'student' ? selectedLop : ''}
          isTeacherUnlocked={isTeacherUnlockedForCurrent}
          onLockTeacher={handleLockTeacher}
          isAdminUnlocked={adminAuth.isAuthenticated}
          onLockAdmin={handleLockAdmin}
          isUnionUnlocked={unionAuth.isAuthenticated}
          onLockUnion={handleLockUnion}
          onOpenGuide={() => setShowGuideModal(true)}
          onOpenRoleLinks={() => setShowRoleLinksModal(true)}
        />

        {/* Dynamic Views */}
        <main>
          <AnimatePresence mode="wait">
            {role === 'teacher' ? (
              isTeacherUnlockedForCurrent ? (
                <motion.div
                  key="teacher-view"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.18 }}
                >
                  <TeacherView
                    selectedLop={activeTeacherLop}
                    lockedLop={lockedLop}
                    setSelectedLop={(newClass) => {
                      if (lockedLop && newClass && newClass.toLowerCase() !== lockedLop.toLowerCase()) {
                        return;
                      }
                      setSelectedLop(newClass);
                      updateTeacherAuth({
                        ...teacherAuth,
                        activeClass: newClass,
                      });
                    }}
                    onOpenLightbox={(src) => setLightboxSrc(src)}
                    teacherAuth={teacherAuth}
                    onLockTeacher={handleLockTeacher}
                    onClassCreated={handleClassCreated}
                  />
                </motion.div>
              ) : (
                <motion.div
                  key="teacher-lock"
                  initial={{ opacity: 0, scale: 0.98 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.98 }}
                  transition={{ duration: 0.18 }}
                >
                  <TeacherLockScreen
                    targetLop={lockedLop || selectedLop}
                    lockedLop={lockedLop}
                    isLockedPortal={Boolean(lockedRole)}
                    onSuccess={handleTeacherAuthSuccess}
                    onCancel={() => {
                      if (!lockedRole) setRole('student');
                    }}
                  />
                </motion.div>
              )
            ) : role === 'admin' ? (
              adminAuth.isAuthenticated ? (
                <motion.div
                  key="admin-view"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.18 }}
                >
                  <AdminView
                    onOpenLightbox={(src) => setLightboxSrc(src)}
                    onLockAdmin={handleLockAdmin}
                    isLockedPortal={Boolean(lockedRole)}
                  />
                </motion.div>
              ) : (
                <motion.div
                  key="admin-lock"
                  initial={{ opacity: 0, scale: 0.98 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.98 }}
                  transition={{ duration: 0.18 }}
                >
                  <AdminLockScreen
                    isLockedPortal={Boolean(lockedRole)}
                    onSuccess={handleAdminAuthSuccess}
                    onCancel={() => {
                      if (!lockedRole) setRole('student');
                    }}
                  />
                </motion.div>
              )
            ) : role === 'union' ? (
              unionAuth.isAuthenticated ? (
                <motion.div
                  key="union-view"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.18 }}
                >
                  <AdminView
                    onOpenLightbox={(src) => setLightboxSrc(src)}
                    onLockAdmin={handleLockUnion}
                    isUnion={true}
                    isLockedPortal={Boolean(lockedRole)}
                  />
                </motion.div>
              ) : (
                <motion.div
                  key="union-lock"
                  initial={{ opacity: 0, scale: 0.98 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.98 }}
                  transition={{ duration: 0.18 }}
                >
                  <UnionLockScreen
                    isLockedPortal={Boolean(lockedRole)}
                    onSuccess={handleUnionAuthSuccess}
                    onCancel={() => {
                      if (!lockedRole) setRole('student');
                    }}
                  />
                </motion.div>
              )
            ) : (
              <motion.div
                key="student-view"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.18 }}
              >
                <StudentView
                  selectedLop={selectedLop}
                  lockedLop={lockedLop}
                  setSelectedLop={(nextLop) => {
                    if (lockedLop) return;
                    setSelectedLop(nextLop);
                  }}
                />
              </motion.div>
            )}
          </AnimatePresence>
        </main>

        {/* Footer info */}
        <footer className="mt-8 text-xs text-[#5B6A61] leading-relaxed border-t border-[#D7DCCB] pt-4">
          <p>
            Hệ thống tự mở điểm danh mỗi ngày theo khung giờ đã cấu hình cho từng lớp — học sinh tự vào điểm danh, không cần giáo viên bấm bắt đầu.
            Giáo viên chỉ cần xem bảng, duyệt đơn xin phép và đóng điểm danh khi hết giờ. Định vị GPS và dấu vân thiết bị giúp phát hiện các trường hợp
            điểm danh hộ phổ biến. Quản trị hệ thống có thể theo dõi tiến độ điểm danh toàn trường theo thời gian thực.
          </p>
        </footer>
      </div>

      {/* Lightbox for Excuse Photos */}
      <LightboxModal
        src={lightboxSrc}
        onClose={() => setLightboxSrc(null)}
      />

      {/* Interactive User Guide Modal */}
      <UserGuideModal
        isOpen={showGuideModal}
        onClose={() => setShowGuideModal(false)}
      />

      {/* Dedicated Role Links & QR Code Generator Modal */}
      <RoleLinksModal
        isOpen={showRoleLinksModal}
        onClose={() => setShowRoleLinksModal(false)}
        currentRole={role}
        selectedLop={selectedLop}
        lockedLop={lockedLop && (role === 'teacher' || lockedRole === 'teacher') ? lockedLop : undefined}
      />
    </div>
  );
}

