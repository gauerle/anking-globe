import React, { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from 'react';
import { auth, signInWithGoogle, signOutUser, getCurrentToken } from '../config/firebase';
import { onAuthStateChanged } from 'firebase/auth';
import { API_BASE, getImageUrl, getAvatarUrl, cleanCards, cleanGroups, cleanUsers } from '../utils/api';
import { EMPTY_GROUP, EMPTY_MEMBER, changeLocation, hasChanges } from '../utils/memberForm';
import { byName, matchesSearch } from '../utils/search';
import { teamLabel } from '../utils/stats';
import Modal from './Modal';
import '../styles/admin.css';

const Poster = lazy(() => import('./Poster'));

function parseLocation(address) {
  if (!address) return '';
  if (typeof address === 'object') {
    const parts = [];
    if (address.city || address.town || address.village || address.municipality) parts.push(address.city || address.town || address.village || address.municipality);
    if (address.state || address.region || address.province) parts.push(address.state || address.region || address.province);
    if (address.country) parts.push(address.country);
    return parts.join(', ');
  }
  const fullParts = address.split(',').map(p => p.trim());
  return fullParts.length <= 3 ? address : fullParts.slice(-3).join(', ');
}

// fetch that rejects on an error status, so a failed request reaches the caller's catch
async function okFetch(url, options) {
  const res = await fetch(url, options);
  if (!res.ok) throw new Error(`Request failed: ${res.status}`);
  return res;
}

// Moves focus to a heading once the page has caught up, for when the button that was pressed
// is gone or its effect is somewhere else on the page
const focusHeading = selector =>
  setTimeout(() => document.querySelector(`.admin-page ${selector}`)?.focus(), 0);

// Photos show at 72px at most, so shrink them before upload
const PHOTO_SIDE = 640;
// A photo already shrunk to PHOTO_SIDE is well under this
const LARGE_PHOTO = 250 * 1024;

async function shrinkImage(file, maxSide = PHOTO_SIDE) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.85);
}

// Places found by a search, listed under the field that asked. Escape closes the list.
function PlaceResults({ results, onPick, onClose, inputId }) {
  // The list goes away with the button that was pressed, so focus returns to the field
  const leave = action => {
    document.getElementById(inputId)?.focus();
    action();
  };

  // Added once and kept: the same Escape can re-render the page before it gets here
  const close = useRef();
  close.current = () => leave(onClose);
  useEffect(() => {
    const onKey = event => {
      if (event.key === 'Escape') close.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <ul className="geocode-results" aria-label="Places found">
      {results.map((r, i) => (
        <li key={i}>
          <button type="button" className="geocode-result" onClick={() => leave(() => onPick(r))}>
            <span className="result-name">{r.display_name}</span>
            <span className="result-coords">{r.lat.toFixed(4)}, {r.lng.toFixed(4)}</span>
          </button>
        </li>
      ))}
      <li className="geocode-credit">Search by <a href="https://nominatim.openstreetmap.org/" target="_blank" rel="noopener noreferrer">Nominatim</a>, data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a></li>
    </ul>
  );
}

function AdminPage({ onBack, mayLeave }) {
  const [authStatus, setAuthStatus] = useState('checking');
  const [isAdmin, setIsAdmin] = useState(false);
  const [currentUser, setCurrentUser] = useState(null);
  
  // Tab state
  const [activeTab, setActiveTab] = useState('members'); // 'members' or 'groups'
  
  const [cards, setCards] = useState([]);
  const [selectedCard, setSelectedCard] = useState(null);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  
  const [formData, setFormData] = useState(EMPTY_MEMBER);
  const [savedForm, setSavedForm] = useState(EMPTY_MEMBER); // the form as it was opened, to notice unsaved changes
  const [place, setPlace] = useState(EMPTY_MEMBER); // the last location known to match its coordinates
  const [geocodeResults, setGeocodeResults] = useState([]);
  const [geocoding, setGeocoding] = useState(false);
  const [geocodeField, setGeocodeField] = useState(null);
  const [geocodeNote, setGeocodeNote] = useState(''); // why a place search shows no results
  const [availableImages, setAvailableImages] = useState([]);
  // A just-uploaded photo stays private until the card is saved, so its preview is the local copy
  const [draftPreview, setDraftPreview] = useState('');
  
  const [pendingUsers, setPendingUsers] = useState([]);
  const [approvedUsers, setApprovedUsers] = useState([]);
  const [showUserManagement, setShowUserManagement] = useState(false);
  const [showEmbedModal, setShowEmbedModal] = useState(false);
  const [embedCopied, setEmbedCopied] = useState(false);
  const [embedHeight, setEmbedHeight] = useState(500);
  const [notification, setNotification] = useState(null);
  const [signInError, setSignInError] = useState('');
  const [loadFailed, setLoadFailed] = useState({ cards: false, groups: false });

  const showError = message => {
    setNotification({ type: 'error', message });
    setTimeout(() => setNotification(current => (current?.message === message ? null : current)), 5000);
  };
  
  // Groups state
  const [groups, setGroups] = useState([]);
  const [selectedGroup, setSelectedGroup] = useState(null);
  const [groupFormData, setGroupFormData] = useState(EMPTY_GROUP);
  const [savedGroupForm, setSavedGroupForm] = useState(EMPTY_GROUP);
  const [groupsLoading, setGroupsLoading] = useState(false);

  // The lists are in name order, narrowed by what is typed above them
  const [memberQuery, setMemberQuery] = useState('');
  const [pickQuery, setPickQuery] = useState('');
  const sortedCards = useMemo(() => [...cards].sort(byName), [cards]);
  const listedCards = sortedCards.filter(card => matchesSearch(card, memberQuery));
  const pickableCards = sortedCards.filter(card => matchesSearch(card, pickQuery));
  
  const fileInputRef = useRef(null);
  const signingInRef = useRef(false);
  // Changes whenever the form moves to another member, so an upload or a search started
  // for one member is dropped instead of landing on the next
  const formRef = useRef({});
  const startForm = () => {
    formRef.current = {};
    setGeocodeResults([]);
    setGeocoding(false);
    setUploading(false);
    setDraftPreview('');
  };
  const formPanelRef = useRef(null);

  // Puts a member or team in its form, as saved
  const openForm = (form) => {
    setFormData(form);
    setSavedForm(form);
    setPlace(form);
    setGeocodeNote('');
  };
  const openGroupForm = (form) => {
    setGroupFormData(form);
    setSavedGroupForm(form);
  };

  const memberChanged = hasChanges(formData, savedForm);
  const groupChanged = hasChanges(groupFormData, savedGroupForm);
  const unsaved = memberChanged || groupChanged;

  const mayDiscard = (changed, name) =>
    !changed || confirm(name ? `Discard your unsaved changes to ${name}?` : 'Discard your unsaved changes?');

  const leave = () => {
    if (mayDiscard(unsaved)) onBack();
  };
  // Asked by the browser's Back button, which leaves without pressing anything here
  useEffect(() => {
    if (!mayLeave) return undefined;
    mayLeave.current = () => mayDiscard(unsaved);
    return () => {
      mayLeave.current = null;
    };
  }, [mayLeave, unsaved]);

  // Closing the tab, reloading or going back in the browser would lose them too
  useEffect(() => {
    if (!unsaved) return undefined;
    const warn = event => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);

  // The form is above the list on a phone, and can be scrolled away on any screen
  const showForm = () => {
    const panel = formPanelRef.current;
    if (panel && panel.getBoundingClientRect().top < 0) panel.scrollIntoView();
  };

  useEffect(() => {
    const before = document.title;
    document.title = 'Member Management · AnKing Globe';
    return () => {
      document.title = before;
    };
  }, []);

  // Each sign-in step replaces the whole page, so focus starts again at its heading
  useEffect(() => {
    if (authStatus !== 'checking' && (!document.activeElement || document.activeElement === document.body)) focusHeading('h1');
  }, [authStatus]);

  // Listen for Firebase auth state changes
  // Nothing one account loaded stays on screen for the next
  const clearSession = () => {
    setIsAdmin(false);
    setPendingUsers([]);
    setApprovedUsers([]);
    setShowUserManagement(false);
    setAvailableImages([]);
    openForm(EMPTY_MEMBER);
    setSelectedCard(null);
    startForm();
    resetGroupForm();
  };

  const lastUidRef = useRef(null);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if ((user?.uid ?? null) !== lastUidRef.current) clearSession();
      lastUidRef.current = user?.uid ?? null;
      if (user) {
        setCurrentUser({
          email: user.email,
          username: user.displayName || user.email,
          picture: getAvatarUrl(user.photoURL)
        });
        // handleSignIn runs its own check, then request
        if (!signingInRef.current) checkAuthStatus();
      } else {
        setCurrentUser(null);
        setAuthStatus('none');
      }
    });
    
    return () => unsubscribe();
  }, []);

  const getAuthHeader = async () => {
    const idToken = await getCurrentToken();
    return idToken ? { 'Authorization': `Bearer ${idToken}` } : {};
  };

  const postAuth = async (path) => {
    const res = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await getAuthHeader()) }
    });
    return res.json();
  };

  const checkAuthStatus = async (requestIfNew = false) => {
    try {
      let data = await postAuth('/auth/check');
      if (requestIfNew && data.status === 'none') data = await postAuth('/auth/request');
      if (data.error) {
        setSignInError(data.error === 'Too many requests' ? 'Too many requests. Try again in an hour.' : 'Your request could not be sent. Try again.');
        setAuthStatus('none');
        return;
      }
      setAuthStatus(data.status);
      setIsAdmin(data.isAdmin || false);
      if (data.status === 'approved' || data.isAdmin) {
        loadCards();
        loadImages();
        loadGroups();
      }
    } catch (err) {
      console.error('Auth check error:', err);
      setAuthStatus('error');
    }
  };

  const handleSignIn = async () => {
    signingInRef.current = true;
    setSignInError('');
    try {
      await signInWithGoogle();
      await checkAuthStatus(true);
    } catch (err) {
      console.error('Sign in error:', err);
      // Closing the Google window is a choice, not a failure
      if (!['auth/popup-closed-by-user', 'auth/cancelled-popup-request'].includes(err.code)) {
        setSignInError(
          err.code === 'auth/popup-blocked'
            ? 'Your browser blocked the Google window. Allow pop-ups for this site, then try again.'
            : 'Sign-in did not work. Try again.'
        );
      }
    } finally {
      signingInRef.current = false;
    }
  };

  const handleSignOut = async () => {
    try {
      await signOutUser();
      clearSession();
      setCurrentUser(null);
      setAuthStatus('none');
    } catch (err) {
      console.error('Sign out error:', err);
    }
  };

  const loadCards = async () => {
    try {
      // Signed in, the API skips its short-lived public copy, so an edit shows at once
      const res = await okFetch(`${API_BASE}/cards`, { headers: await getAuthHeader() });
      setCards(cleanCards(await res.json()));
      setLoadFailed(prev => ({ ...prev, cards: false }));
    } catch (err) {
      console.error('Load cards error:', err);
      setLoadFailed(prev => ({ ...prev, cards: true }));
      showError('Members did not load.');
    }
  };

  const loadImages = async () => {
    try {
      const res = await okFetch(`${API_BASE}/images`, { headers: await getAuthHeader() });
      const data = await res.json();
      setAvailableImages(Array.isArray(data) ? data.filter(name => typeof name === 'string') : []);
    } catch (err) {
      console.error('Load images error:', err);
    }
  };

  const loadGroups = async () => {
    try {
      const res = await okFetch(`${API_BASE}/groups`, { headers: await getAuthHeader() });
      setGroups(cleanGroups(await res.json()));
      setLoadFailed(prev => ({ ...prev, groups: false }));
    } catch (err) {
      console.error('Load groups error:', err);
      setLoadFailed(prev => ({ ...prev, groups: true }));
      showError('Teams did not load.');
    }
  };

  const loadPendingUsers = async () => {
    if (!isAdmin) return;
    try {
      const [pendingRes, approvedRes] = await Promise.all([
        okFetch(`${API_BASE}/users/pending`, { headers: await getAuthHeader() }),
        okFetch(`${API_BASE}/users/approved`, { headers: await getAuthHeader() })
      ]);
      setPendingUsers(cleanUsers(await pendingRes.json()));
      setApprovedUsers(cleanUsers(await approvedRes.json()));
    } catch (err) {
      console.error('Load users error:', err);
      showError('Users did not load.');
    }
  };

  useEffect(() => {
    if (isAdmin) loadPendingUsers();
  }, [isAdmin]);

  const approveUser = async (email) => {
    try {
      const res = await fetch(`${API_BASE}/users/${encodeURIComponent(email)}/approve`, {
        method: 'POST',
        headers: await getAuthHeader()
      });
      if (!res.ok) throw new Error(`Request failed: ${res.status}`);
      setNotification({ type: 'success', message: `Approved ${email}` });
      setTimeout(() => setNotification(null), 3000);
      focusHeading('.user-section h2');
      loadPendingUsers();
    } catch (err) {
      console.error('Approve error:', err);
      showError(`${email} was not approved. Try again.`);
    }
  };

  const denyUser = async (email) => {
    if (!confirm(`Deny access for ${email}? Their request is removed.`)) return;
    try {
      await okFetch(`${API_BASE}/users/${encodeURIComponent(email)}`, {
        method: 'DELETE',
        headers: await getAuthHeader()
      });
      setNotification({ type: 'success', message: `Denied ${email}` });
      setTimeout(() => setNotification(null), 3000);
      focusHeading('.user-section h2');
      loadPendingUsers();
    } catch (err) {
      console.error('Deny error:', err);
      showError(`${email} was not denied. Try again.`);
    }
  };

  const revokeUser = async (email) => {
    if (!confirm(`Revoke access for ${email}?`)) return;
    try {
      await okFetch(`${API_BASE}/users/${encodeURIComponent(email)}/revoke`, {
        method: 'POST',
        headers: await getAuthHeader()
      });
      setNotification({ type: 'success', message: `Revoked access for ${email}` });
      setTimeout(() => setNotification(null), 3000);
      focusHeading('.user-section h2');
      loadPendingUsers();
    } catch (err) {
      console.error('Revoke error:', err);
      showError(`${email} still has access. Try again.`);
    }
  };

  // Searches only when asked: the map data provider does not allow search-as-you-type
  const geocodeLocation = async (field) => {
    const query = formData[field].trim();
    setGeocodeField(field);
    setGeocodeNote('');
    if (query.length < 3) { setGeocodeResults([]); setGeocodeNote('Type at least 3 letters to search.'); return; }
    const form = formRef.current;
    setGeocoding(true);
    try {
      const res = await okFetch(`${API_BASE}/geocode?q=${encodeURIComponent(query)}`, { headers: await getAuthHeader() });
      const data = await res.json();
      if (form !== formRef.current) return;
      const found = Array.isArray(data) ? data.filter(r => Number.isFinite(r?.lat) && Number.isFinite(r?.lng)).slice(0, 5) : [];
      setGeocodeResults(found);
      if (found.length === 0) setGeocodeNote('No places found. Check the spelling, or try the city and country.');
    } catch {
      if (form !== formRef.current) return;
      setGeocodeResults([]);
      setGeocodeNote('The search did not work. Try again in a moment.');
    }
    setGeocoding(false);
  };

  const searchOnEnter = field => e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      geocodeLocation(field);
    }
  };

  const selectGeocode = (result) => {
    const found = {
      location: parseLocation(result.address) || result.display_name,
      lat: result.lat.toString(),
      lng: result.lng.toString()
    };
    setFormData(prev => ({ ...prev, ...found }));
    setPlace(found);
    setGeocodeResults([]);
  };

  const handleFormChange = (field, value) => {
    setFormData(prev => (field === 'location' ? changeLocation(prev, place, value) : { ...prev, [field]: value }));
    if (field === 'image') setDraftPreview('');
    if (field === geocodeField) setGeocodeNote('');
  };

  const handleImageUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    
    if (!file.type.match(/^image\/(png|jpe?g|webp)$/)) {
      alert('Please select a PNG, JPG, or WebP image.');
      return;
    }
    
    if (file.size > 20 * 1024 * 1024) {
      alert('Image too large. Max 20MB.');
      return;
    }
    
    const form = formRef.current;
    setUploading(true);
    
    try {
      const photo = await shrinkImage(file);
      const res = await fetch(`${API_BASE}/images/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getAuthHeader()) },
        body: JSON.stringify({ data: photo })
      });

      if (res.ok) {
        const data = await res.json();
        if (form !== formRef.current) return;
        if (typeof data.image !== 'string' || !data.image.startsWith('draft:')) throw new Error('Unexpected reply');
        setFormData(prev => ({ ...prev, image: data.image }));
        setDraftPreview(photo);
      } else {
        const err = await res.json().catch(() => ({}));
        if (form === formRef.current) alert(err.error || 'Upload failed');
      }
    } catch {
      if (form === formRef.current) alert('Upload failed');
    } finally {
      if (form === formRef.current) setUploading(false);
      e.target.value = '';
    }
    
    e.target.value = '';
  };

  const resetForm = () => {
    openForm(EMPTY_MEMBER);
    setSelectedCard(null);
    startForm();
  };

  const selectCardForEdit = (card) => {
    showForm();
    // Choosing the member already in the form keeps what was typed
    if (memberChanged && selectedCard?.id === card.id) {
      focusHeading('.admin-form-panel h2');
      return;
    }
    if (!mayDiscard(memberChanged, savedForm.name)) return;
    setSelectedCard(card);
    openForm({
      name: card.name || '',
      title: card.title || '',
      university: card.university || '',
      location: card.location || '',
      lat: card.lat?.toString() || '',
      lng: card.lng?.toString() || '',
      image: card.image || ''
    });
    startForm();
    focusHeading('.admin-form-panel h2');
  };

  const saveCard = async (e) => {
    e.preventDefault();
    if (!formData.name || !formData.location || !formData.lat || !formData.lng) {
      alert('Please fill required fields');
      return;
    }
    
    setLoading(true);
    const payload = {
      ...formData,
      lat: parseFloat(formData.lat),
      lng: parseFloat(formData.lng),
      ...(selectedCard?.starColor && { starColor: selectedCard.starColor })
    };
    
    try {
      const url = selectedCard ? `${API_BASE}/cards/${selectedCard.id}` : `${API_BASE}/cards`;
      const method = selectedCard ? 'PUT' : 'POST';
      
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json', ...(await getAuthHeader()) },
        body: JSON.stringify(payload)
      });
      
      if (res.ok) {
        const published = formData.image.startsWith('draft:');
        resetForm();
        loadCards();
        setNotification({ type: 'success', message: `${selectedCard ? 'Saved' : 'Added'} ${formData.name}` });
        setTimeout(() => setNotification(null), 3000);
        if (published) loadImages();
      } else {
        const err = await res.json();
        alert(err.error || 'Save failed');
      }
    } catch {
      alert('Save failed');
    }
    setLoading(false);
  };

  const deleteCard = async (id) => {
    const name = cards.find(card => card.id === id)?.name;
    if (!confirm(`Delete ${name}? This cannot be undone.`)) return;
    try {
      await okFetch(`${API_BASE}/cards/${id}`, { method: 'DELETE', headers: await getAuthHeader() });
      loadCards();
      if (selectedCard?.id === id) resetForm();
      setNotification({ type: 'success', message: `Deleted ${name}` });
      setTimeout(() => setNotification(null), 3000);
      focusHeading('.table-header h2');
    } catch {
      alert('Delete failed');
    }
  };

  // ============ Groups Functions ============
  
  const resetGroupForm = () => {
    openGroupForm(EMPTY_GROUP);
    setSelectedGroup(null);
  };

  const selectGroupForEdit = (group) => {
    showForm();
    if (groupChanged && selectedGroup?.id === group.id) {
      focusHeading('.admin-form-panel h2');
      return;
    }
    if (!mayDiscard(groupChanged, savedGroupForm.name)) return;
    setSelectedGroup(group);
    openGroupForm({
      name: group.name || '',
      color: group.color || '#9333ea',
      memberIds: group.memberIds || []
    });
    focusHeading('.admin-form-panel h2');
  };

  const toggleMemberInGroup = (cardId) => {
    setGroupFormData(prev => {
      const newMemberIds = prev.memberIds.includes(cardId)
        ? prev.memberIds.filter(id => id !== cardId)
        : [...prev.memberIds, cardId];
      return { ...prev, memberIds: newMemberIds };
    });
  };

  const saveGroup = async (e) => {
    e.preventDefault();
    if (!groupFormData.name) {
      alert('Please enter a team name');
      return;
    }
    
    setGroupsLoading(true);
    
    try {
      const url = selectedGroup ? `${API_BASE}/groups/${selectedGroup.id}` : `${API_BASE}/groups`;
      const method = selectedGroup ? 'PUT' : 'POST';
      
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json', ...(await getAuthHeader()) },
        body: JSON.stringify(groupFormData)
      });
      
      if (res.ok) {
        resetGroupForm();
        loadGroups();
        setNotification({ type: 'success', message: selectedGroup ? 'Team updated' : 'Team created' });
        setTimeout(() => setNotification(null), 3000);
      } else {
        const err = await res.json();
        alert(err.error || 'Save failed');
      }
    } catch {
      alert('Save failed');
    }
    setGroupsLoading(false);
  };

  const deleteGroup = async (id) => {
    if (!confirm(`Delete the team ${groups.find(group => group.id === id)?.name}? Its members stay on the globe.`)) return;
    try {
      await okFetch(`${API_BASE}/groups/${id}`, { method: 'DELETE', headers: await getAuthHeader() });
      loadGroups();
      if (selectedGroup?.id === id) resetGroupForm();
      setNotification({ type: 'success', message: 'Team deleted' });
      setTimeout(() => setNotification(null), 3000);
      focusHeading('.table-header h2');
    } catch {
      alert('Delete failed');
    }
  };

  // Export image: null while closed, else 'all' or a group id
  const [exportTeam, setExportTeam] = useState(null);
  const exportEdits = useRef({}); // a title or subtitle typed for this export
  const closeExport = useCallback(() => {
    exportEdits.current = {};
    setExportTeam(null);
  }, []);
  const [exportSwitched, setExportSwitched] = useState(false); // the team was changed inside the window
  const exportGroup = groups.find(g => g.id === exportTeam);
  const exportMembers = exportGroup ? cards.filter(card => exportGroup.memberIds?.includes(card.id)) : cards;

  // Photos added before uploads were shrunk can be several megabytes each, and every visitor
  // downloads every one of them to show it at about 50 pixels. They are found by asking the
  // bucket for each photo's size, and are shrunk in one go like a fresh upload.
  const [largePhotos, setLargePhotos] = useState([]);
  const [shrinking, setShrinking] = useState(null); // progress text while photos are being shrunk

  useEffect(() => {
    let current = true;
    Promise.all(
      cards
        .filter(card => getImageUrl(card.image))
        .map(card =>
          fetch(getImageUrl(card.image), { method: 'HEAD' })
            .then(res => (Number(res.headers.get('content-length')) > LARGE_PHOTO ? card : null))
            .catch(() => null)
        )
    ).then(found => current && setLargePhotos(found.filter(Boolean)));
    return () => {
      current = false;
    };
  }, [cards]);

  const shrinkLargePhotos = async () => {
    const list = largePhotos;
    if (!confirm(`Shrink ${list.length} large ${list.length === 1 ? 'photo' : 'photos'}? Each is replaced by a ${PHOTO_SIDE}px copy, the size new uploads get.`)) return;
    let failed = 0;
    for (const [index, card] of list.entries()) {
      setShrinking(`Shrinking photos: ${index + 1} of ${list.length}`);
      try {
        const blob = await okFetch(getImageUrl(card.image)).then(res => res.blob());
        const headers = { 'Content-Type': 'application/json', ...(await getAuthHeader()) };
        const upload = await okFetch(`${API_BASE}/images/upload`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ data: await shrinkImage(blob) }),
        }).then(res => res.json());
        if (typeof upload.image !== 'string' || !upload.image.startsWith('draft:')) throw new Error('Unexpected reply');
        // Saving the card publishes the new photo, and the server removes the old one once no card uses it
        await okFetch(`${API_BASE}/cards/${card.id}`, {
          method: 'PUT',
          headers,
          body: JSON.stringify({
            name: card.name,
            title: card.title || '',
            university: card.university || '',
            location: card.location || '',
            lat: card.lat,
            lng: card.lng,
            image: upload.image,
          }),
        });
      } catch (err) {
        console.error('Shrink photo error:', card.name, err);
        failed++;
      }
    }
    setShrinking(null);
    await Promise.all([loadCards(), loadImages()]);
    setNotification(
      failed
        ? { type: 'error', message: `${failed} of ${list.length} photos could not be shrunk` }
        : { type: 'success', message: `Shrunk ${list.length} ${list.length === 1 ? 'photo' : 'photos'}` }
    );
    setTimeout(() => setNotification(null), 4000);
  };

  // Embed code generation
  const [embedGroup, setEmbedGroup] = useState('all');
  
  const getEmbedUrl = () => {
    const base = window.location.origin + (import.meta.env.BASE_URL || '/');
    const params = new URLSearchParams({ embed: 'true' });
    if (embedGroup && embedGroup !== 'all') {
      params.set('group', embedGroup);
    }
    return `${base}?${params.toString()}`;
  };

  const getEmbedGroupName = () => {
    const group = groups.find(g => g.id === embedGroup);
    return group ? teamLabel(group.name) : 'AnKing team';
  };

  const generateIframeCode = () => {
    return `<iframe 
  src="${getEmbedUrl()}" 
  width="100%" 
  height="${embedHeight}" 
  frameborder="0" 
  allow="accelerometer; gyroscope"
  style="border-radius: 12px; overflow: hidden;"
></iframe>`;
  };

  const copyEmbedCode = () => {
    navigator.clipboard.writeText(generateIframeCode());
    setEmbedCopied(true);
    setTimeout(() => setEmbedCopied(false), 2000);
  };

  // Auth screens
  if (authStatus === 'checking') return <main className="admin-page"><div className="admin-auth"><div className="auth-loading" role="status">Checking authentication...</div></div></main>;

  if (authStatus === 'error') return (
    <main className="admin-page"><div className="admin-auth">
      <button className="back-button" onClick={onBack}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>Back to Globe</button>
      <div className="auth-card error"><h1 tabIndex={-1}>Authentication Error</h1><button onClick={handleSignOut}>Try Again</button></div>
    </div></main>
  );

  if (authStatus === 'none') return (
    <main className="admin-page"><div className="admin-auth">
      <button className="back-button" onClick={onBack}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>Back to Globe</button>
      <div className="auth-card">
        <h1 tabIndex={-1}>Admin Access</h1>
        <p>Sign in with Google to request access.</p>
        <button className="google-sign-in-btn" onClick={handleSignIn}>
          <svg width="18" height="18" viewBox="0 0 24 24"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>
          Sign in with Google
        </button>
        {signInError && <p className="auth-error" role="alert">{signInError}</p>}
        <p className="auth-note">Admins will be notified to approve your request.</p>
      </div>
    </div></main>
  );

  if (authStatus === 'pending') return (
    <main className="admin-page"><div className="admin-auth">
      <button className="back-button" onClick={onBack}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>Back to Globe</button>
      <div className="auth-card pending"><h1 tabIndex={-1}>Access Pending</h1>
        {currentUser && <div className="pending-user-info">{currentUser.picture && <img src={currentUser.picture} alt="" className="pending-avatar"/>}<p><strong>{currentUser.username}</strong></p><p>{currentUser.email}</p></div>}
        <p>An admin has been notified and will review your request.</p>
        <button className="google-sign-in-btn" onClick={handleSignOut}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>
            <polyline points="16 17 21 12 16 7"/>
            <line x1="21" y1="12" x2="9" y2="12"/>
          </svg>
          Use another account
        </button>
      </div>
    </div></main>
  );

  // Main admin UI
  return (
    <main className="admin-page">
      <div className="admin-header">
        <button className="back-button" onClick={leave}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>Back to Globe</button>
        <img src={import.meta.env.BASE_URL + 'anking-logo.svg'} alt="AnKing" className="admin-logo"/>
        <h1 tabIndex={-1}>Member Management</h1>
        <div className="admin-user">
          {currentUser?.picture && <img src={currentUser.picture} alt="" className="user-avatar"/>}
          <span>{currentUser?.username || currentUser?.email}</span>
          {isAdmin && <span className="admin-badge">Admin</span>}
          {isAdmin && <button className={`user-mgmt-btn ${showUserManagement ? 'active' : ''}`} aria-expanded={showUserManagement} onClick={() => { setShowUserManagement(!showUserManagement); loadPendingUsers(); }}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>Users{pendingUsers.length > 0 && <span className="pending-count">{pendingUsers.length}<span className="sr-only"> pending</span></span>}
          </button>}
          <button className="embed-btn" onClick={() => setShowEmbedModal(true)}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>
            Embed
          </button>
          <button className="embed-btn" onClick={() => { setExportSwitched(false); setExportTeam('all'); }} disabled={cards.length === 0}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 20h14"/></svg>
            Export image
          </button>
          {largePhotos.length > 0 && (
            <button
              className="embed-btn"
              onClick={shrinkLargePhotos}
              disabled={Boolean(shrinking)}
              title="Some photos are far larger than the globe needs, which slows the page for every visitor"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/></svg>
              {shrinking || `Shrink ${largePhotos.length} large ${largePhotos.length === 1 ? 'photo' : 'photos'}`}
            </button>
          )}
          <button className="logout-btn" onClick={handleSignOut}>Sign Out</button>
        </div>
      </div>

      {isAdmin && showUserManagement && (
        <div className="user-management-panel">
          <div className="user-section"><h2 tabIndex={-1}>Pending ({pendingUsers.length})</h2>
            {pendingUsers.length === 0 ? <p className="no-users">No pending requests</p> : <ul>{pendingUsers.map(u => <li key={u.email}><div className="user-info">{u.picture && <img src={u.picture} alt="" className="list-avatar"/>}<div><span className="user-name">{u.username}</span><span className="user-email">{u.email}</span></div></div><div className="user-actions"><button className="approve" onClick={() => approveUser(u.email)} aria-label={`Approve ${u.email}`}>Approve</button><button className="deny" onClick={() => denyUser(u.email)} aria-label={`Deny ${u.email}`}>Deny</button></div></li>)}</ul>}
          </div>
          <div className="user-section"><h2>Approved ({approvedUsers.length})</h2>
            <ul>{approvedUsers.map(u => <li key={u.email}><div className="user-info">{u.picture && <img src={u.picture} alt="" className="list-avatar"/>}<div><span className="user-name">{u.username || 'Unknown'}</span><span className="user-email">{u.email}</span></div></div><button className="revoke" onClick={() => revokeUser(u.email)} aria-label={`Revoke access for ${u.email}`}>Revoke</button></li>)}</ul>
          </div>
        </div>
      )}

      {exportTeam && (
        <Suspense fallback={null}>
          <Modal className="poster" labelledBy="poster-title" onClose={closeExport}>
            <Poster
              key={exportTeam}
              members={exportMembers}
              teamName={exportGroup?.name}
              teams={groups}
              teamId={exportTeam}
              onTeam={id => { setExportSwitched(true); setExportTeam(id); }}
              focusTeam={exportSwitched}
              theme="light"
              edits={exportEdits}
              onClose={closeExport}
            />
          </Modal>
        </Suspense>
      )}

      {showEmbedModal && (
        <Modal className="embed-modal-overlay" labelledBy="embed-title" onClose={() => setShowEmbedModal(false)}>
          <div className="embed-modal-backdrop" onClick={() => setShowEmbedModal(false)} />
          <div className="embed-modal">
            <button className="embed-modal-close" onClick={() => setShowEmbedModal(false)} aria-label="Close"><span aria-hidden="true">×</span></button>
            <h2 id="embed-title">Embed Globe</h2>
            <p className="embed-description">
              Embed the <strong>live globe</strong> on any website. It shows real-time data.
            </p>
            
            <div className="embed-setting">
              <label htmlFor="embed-group">Team to display:</label>
              <select 
                id="embed-group"
                value={embedGroup} 
                onChange={e => setEmbedGroup(e.target.value)}
                className="embed-group-select"
              >
                <option value="all">Everyone</option>
                {groups.map(g => (
                  <option key={g.id} value={g.id}>{g.name}</option>
                ))}
              </select>
            </div>
            
            <div className="embed-setting">
              <label htmlFor="embed-height">Height:</label>
              <div className="embed-height-input">
                <input 
                  id="embed-height"
                  type="number" 
                  value={embedHeight} 
                  onChange={e => setEmbedHeight(parseInt(e.target.value) || 500)}
                  min="300"
                  max="1000"
                />
                <span>px</span>
              </div>
            </div>
            
            <div className="embed-info">
              <span>Caption will show: <strong>{getEmbedGroupName()}</strong></span>
            </div>
            
            <div className="embed-preview">
              <div className="embed-preview-header">
                <span>iframe Code</span>
              </div>
              <pre>{generateIframeCode()}</pre>
            </div>
            
            <div className="embed-actions">
              <button className="embed-copy-btn" onClick={copyEmbedCode}>
                {embedCopied ? 'Copied' : 'Copy Embed Code'}
              </button>
              <a 
                className="embed-preview-btn" 
                href={getEmbedUrl()} 
                target="_blank" 
                rel="noopener noreferrer"
              >
                Preview Embed
              </a>
            </div>
            
            <div className="embed-instructions">
              <h3>How to use:</h3>
              <ul>
                <li><strong>Discourse:</strong> Paste in an HTML block</li>
                <li><strong>Wix:</strong> Add "Embed HTML" element</li>
                <li><strong>WordPress:</strong> Use "Custom HTML" block</li>
              </ul>
              <p className="embed-note">Live data. Updates automatically.</p>
            </div>
            <p className="sr-only" role="status">{embedCopied && 'Embed code copied'}</p>
          </div>
        </Modal>
      )}

      {/* Tab Navigation */}
      <div className="admin-tabs">
        <button 
          className={`admin-tab ${activeTab === 'members' ? 'active' : ''}`}
          aria-pressed={activeTab === 'members'}
          onClick={() => setActiveTab('members')}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/>
            <circle cx="9" cy="7" r="4"/>
            <path d="M23 21v-2a4 4 0 0 0-3-3.87"/>
            <path d="M16 3.13a4 4 0 0 1 0 7.75"/>
          </svg>
          Members
        </button>
        <button 
          className={`admin-tab ${activeTab === 'groups' ? 'active' : ''}`}
          aria-pressed={activeTab === 'groups'}
          onClick={() => setActiveTab('groups')}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <rect x="3" y="3" width="7" height="7"/>
            <rect x="14" y="3" width="7" height="7"/>
            <rect x="14" y="14" width="7" height="7"/>
            <rect x="3" y="14" width="7" height="7"/>
          </svg>
          Teams
        </button>
      </div>

      {/* Members Tab Content */}
      {activeTab === 'members' && (
        <div className="admin-content">
          <div className="admin-form-panel" ref={formPanelRef}>
            <h2 tabIndex={-1}>{selectedCard ? 'Edit Member' : 'Add New Member'}</h2>
            <form onSubmit={saveCard}>
              <div className="form-group"><label htmlFor="member-name">Name *</label><input id="member-name" type="text" maxLength={120} value={formData.name} onChange={e => handleFormChange('name', e.target.value)} placeholder="John Doe" required/></div>
              <div className="form-group"><label htmlFor="member-title">Title / Role</label><input id="member-title" type="text" maxLength={120} value={formData.title} onChange={e => handleFormChange('title', e.target.value)} placeholder="Medical Student..."/></div>
              <div className="form-group"><label htmlFor="member-university">University</label>
                <div className="geocode-row"><input id="member-university" type="text" maxLength={200} value={formData.university} onChange={e => handleFormChange('university', e.target.value)} onKeyDown={searchOnEnter('university')} placeholder="e.g. Harvard Medical School"/><button type="button" className="upload-btn" onClick={() => geocodeLocation('university')} disabled={geocoding} aria-label="Find location of university">Find location</button></div>
                <div className="geocode-loading" role="status">{geocoding && geocodeField === 'university' && 'Searching...'}</div>
                {geocodeNote && geocodeField === 'university' && <p className="location-hint" role="status">{geocodeNote}</p>}
                {geocodeResults.length > 0 && geocodeField === 'university' && <PlaceResults results={geocodeResults} onPick={selectGeocode} onClose={() => setGeocodeResults([])} inputId="member-university"/>}
              </div>
              <div className="form-group"><label htmlFor="member-location">Location * (City, Region, Country)</label>
                <div className="geocode-row"><input id="member-location" type="text" maxLength={200} value={formData.location} onChange={e => handleFormChange('location', e.target.value)} onKeyDown={searchOnEnter('location')} placeholder="Boston, MA, USA" required/><button type="button" className="upload-btn" onClick={() => geocodeLocation('location')} disabled={geocoding} aria-label="Search location">Search</button></div>
                <div className="geocode-loading" role="status">{geocoding && geocodeField === 'location' && 'Searching...'}</div>
                {geocodeNote && geocodeField === 'location' && <p className="location-hint" role="status">{geocodeNote}</p>}
                {geocodeResults.length > 0 && geocodeField === 'location' && <PlaceResults results={geocodeResults} onPick={selectGeocode} onClose={() => setGeocodeResults([])} inputId="member-location"/>}
                {formData.location.trim() && !formData.lat && !formData.lng && !(geocodeNote && geocodeField === 'location') && <p className="location-hint" role="status">Press Search and pick a result to place the pin.</p>}
              </div>
              <div className="form-row">
                <div className="form-group"><label htmlFor="member-lat">Latitude *</label><input id="member-lat" type="number" step="any" min="-90" max="90" value={formData.lat} onChange={e => handleFormChange('lat', e.target.value)} placeholder="42.3601" required/></div>
                <div className="form-group"><label htmlFor="member-lng">Longitude *</label><input id="member-lng" type="number" step="any" min="-180" max="180" value={formData.lng} onChange={e => handleFormChange('lng', e.target.value)} placeholder="-71.0589" required/></div>
              </div>
              <div className="form-group">
                <label htmlFor="member-image">Profile Image</label>
                <div className="image-input-row">
                  <select id="member-image" value={formData.image.startsWith('draft:') ? formData.image : formData.image.split('/').pop()} onChange={e => handleFormChange('image', e.target.value)}>
                    <option value="">No image</option>
                    {formData.image.startsWith('draft:') && <option value={formData.image}>New photo (published when saved)</option>}
                    {availableImages.map(img => <option key={img} value={img}>{img}</option>)}
                  </select>
                  <input type="file" ref={fileInputRef} onChange={handleImageUpload} accept="image/png,image/jpeg,image/webp" style={{display:'none'}}/>
                  <button type="button" className="upload-btn" onClick={() => fileInputRef.current?.click()} disabled={uploading}>
                    {uploading ? 'Uploading...' : 'Upload'}
                  </button>
                </div>
                {formData.image && <div className="image-preview"><img src={formData.image.startsWith('draft:') ? draftPreview : getImageUrl(formData.image)} alt="Preview"/></div>}
              </div>
              <div className="form-actions"><button type="submit" className="primary" disabled={loading || uploading}>{loading ? 'Saving...' : (selectedCard ? 'Update' : 'Add Member')}</button>{selectedCard && <button type="button" className="secondary" onClick={() => { resetForm(); focusHeading('.admin-form-panel h2'); }}>Cancel</button>}</div>
            </form>
          </div>
          
          <div className="admin-table-panel">
            <div className="table-header"><h2 tabIndex={-1}>Members ({cards.length})</h2>
              {cards.length > 0 && <input className="list-search" type="search" value={memberQuery} onChange={e => setMemberQuery(e.target.value)} placeholder="Search members" aria-label="Search members"/>}
            </div>
            <div className="table-container">
              <table><thead><tr><th>Image</th><th>Name</th><th>Title</th><th>University</th><th>Location</th><th>Lat</th><th>Lng</th><th>Actions</th></tr></thead>
                <tbody>{listedCards.map(c => <tr key={c.id} className={selectedCard?.id === c.id ? 'selected' : ''} onClick={() => selectCardForEdit(c)}>
                  <td className="img-cell">{c.image ? <img src={getImageUrl(c.image)} alt={c.name}/> : <div className="no-image">?</div>}</td>
                  <td className="name-cell">{c.name}</td><td>{c.title || '-'}</td><td className="uni-cell">{c.university || '-'}</td><td className="location-cell">{c.location}</td>
                  <td className="coord-cell">{c.lat?.toFixed(2)}</td><td className="coord-cell">{c.lng?.toFixed(2)}</td>
                  <td className="actions-cell"><button className="edit-btn" onClick={e => { e.stopPropagation(); selectCardForEdit(c); }} aria-label={`Edit ${c.name}`}>Edit</button><button className="delete-btn" onClick={e => { e.stopPropagation(); deleteCard(c.id); }} aria-label={`Delete ${c.name}`}>Delete</button></td>
                </tr>)}{cards.length === 0 && <tr><td colSpan="8" className="empty-row">{loadFailed.cards ? <>Members did not load. <button type="button" className="edit-btn" onClick={loadCards}>Try again</button></> : 'No members yet.'}</td></tr>}{cards.length > 0 && listedCards.length === 0 && <tr><td colSpan="8" className="empty-row">Nobody matches “{memberQuery.trim()}”.</td></tr>}</tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Groups Tab Content */}
      {activeTab === 'groups' && (
        <div className="admin-content">
          <div className="admin-form-panel" ref={formPanelRef}>
            <h2 tabIndex={-1}>{selectedGroup ? 'Edit Team' : 'Create Team'}</h2>
            <form onSubmit={saveGroup}>
              <div className="form-group">
                <label htmlFor="group-name">Team Name *</label>
                <input 
                  id="group-name"
                  type="text" 
                  value={groupFormData.name} 
                  onChange={e => setGroupFormData(prev => ({ ...prev, name: e.target.value }))} 
                  placeholder="e.g. Editors, Reviewers, US Team"
                  required
                />
              </div>
              
              <div className="form-group" role="group" aria-labelledby="group-members">
                <span className="form-label" id="group-members">Members ({groupFormData.memberIds.length} selected)</span>
                {cards.length > 0 && <input className="list-search" type="search" value={pickQuery} onChange={e => setPickQuery(e.target.value)} onKeyDown={e => e.key === 'Enter' && e.preventDefault()} placeholder="Search members" aria-label="Search members to add"/>}
                <div className="member-select-list">
                  {pickableCards.map(card => (
                    <label key={card.id} className="member-select-item">
                      <input
                        type="checkbox"
                        checked={groupFormData.memberIds.includes(card.id)}
                        onChange={() => toggleMemberInGroup(card.id)}
                      />
                      <span className="member-select-name">{card.name}</span>
                      <span className="member-select-location">{card.location}</span>
                    </label>
                  ))}
                  {cards.length > 0 && pickableCards.length === 0 && <p className="no-members">Nobody matches “{pickQuery.trim()}”.</p>}
                  {cards.length === 0 && <p className="no-members">No members available. Add members first.</p>}
                </div>
              </div>
              
              <div className="form-actions">
                <button type="submit" className="primary" disabled={groupsLoading}>
                  {groupsLoading ? 'Saving...' : (selectedGroup ? 'Update Team' : 'Create Team')}
                </button>
                {selectedGroup && (
                  <button type="button" className="secondary" onClick={() => { resetGroupForm(); focusHeading('.admin-form-panel h2'); }}>Cancel</button>
                )}
              </div>
            </form>
          </div>
          
          <div className="admin-table-panel">
            <div className="table-header"><h2 tabIndex={-1}>Teams ({groups.length})</h2></div>
            <div className="table-container">
              <table>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Members</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {groups.map(g => (
                    <tr 
                      key={g.id} 
                      className={selectedGroup?.id === g.id ? 'selected' : ''}
                      onClick={() => selectGroupForEdit(g)}
                    >
                      <td className="name-cell">{g.name}</td>
                      <td>
                        <span className="member-count">{g.memberIds?.length || 0}</span>
                        {g.memberIds?.length > 0 && (
                          <span className="member-preview">
                            {g.memberIds.slice(0, 3).map(id => {
                              const card = cards.find(c => c.id === id);
                              return card ? card.name.split(' ')[0] : '';
                            }).filter(Boolean).join(', ')}
                            {g.memberIds.length > 3 && ` +${g.memberIds.length - 3}`}
                          </span>
                        )}
                      </td>
                      <td className="actions-cell">
                        <button className="edit-btn" onClick={e => { e.stopPropagation(); selectGroupForEdit(g); }} aria-label={`Edit ${g.name}`}>Edit</button>
                        <button className="delete-btn" onClick={e => { e.stopPropagation(); deleteGroup(g.id); }} aria-label={`Delete ${g.name}`}>Delete</button>
                      </td>
                    </tr>
                  ))}
                  {groups.length === 0 && (
                    <tr><td colSpan="3" className="empty-row">{loadFailed.groups ? <>Teams did not load. <button type="button" className="edit-btn" onClick={loadGroups}>Try again</button></> : 'No teams yet. Create one to organize members.'}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Always present, so screen readers announce each notice as it arrives */}
      <div role="status">
        {notification && (
          <div className={`toast-notification ${notification.type}`}>
            {notification.message}
          </div>
        )}
      </div>
    </main>
  );
}

export default AdminPage;