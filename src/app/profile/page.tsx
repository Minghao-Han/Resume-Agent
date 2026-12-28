"use client";

import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { CircleX, GraduationCap, Loader2, Plus, Trash2, UserRound, Wrench, X } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { apiDelete, apiGet, apiPost, apiPut } from "@/lib/apiClient";
import { failureReason, groupSkills, profileErrors, saveFailureText } from "@/lib/profileView";
import { useReportDirty } from "@/lib/unsavedChanges";

type Education = {
  id?: string;
  school: string;
  degree: string;
  major: string;
  startDate: string;
  endDate: string;
  region: string;
  relevantCourses: string;
  gpa: string;
};

type Skill = {
  id: string;
  name: string;
  category: string;
};

type Profile = {
  name: string;
  phone: string;
  email: string;
  location: string;
  github: string;
  linkedin: string;
  educations: Education[];
};

type BasicKey = "name" | "email" | "phone" | "location" | "github" | "linkedin";

const EMPTY_EDUCATION: Education = {
  school: "",
  degree: "",
  major: "",
  startDate: "",
  endDate: "",
  region: "",
  relevantCourses: "",
  gpa: "",
};
const EMPTY_PROFILE: Profile = {
  name: "",
  phone: "",
  email: "",
  location: "",
  github: "",
  linkedin: "",
  educations: [],
};

// Exactly the fields the profile API stores.
const BASICS: { key: BasicKey; label: string; placeholder?: string }[] = [
  { key: "name", label: "姓名" },
  { key: "email", label: "邮箱" },
  { key: "phone", label: "电话" },
  { key: "location", label: "所在地", placeholder: "如：上海" },
  { key: "github", label: "GitHub", placeholder: "可选，如 github.com/yourname" },
  { key: "linkedin", label: "LinkedIn", placeholder: "可选，如 linkedin.com/in/yourname" },
];

export default function ProfilePage() {
  const [profile, setProfile] = useState<Profile>(EMPTY_PROFILE);
  const [savedSnapshot, setSavedSnapshot] = useState<Profile>(EMPTY_PROFILE);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // A field's error shows once the user has left it, or after a save attempt.
  const [touched, setTouched] = useState<Partial<Record<BasicKey, boolean>>>({});
  const [attempted, setAttempted] = useState(false);

  // Without a loaded profile there is no form, so nothing can be dirty (and an empty form cannot overwrite the saved one).
  const isDirty = !loading && loadError === null && JSON.stringify(profile) !== JSON.stringify(savedSnapshot);
  useReportDirty(isDirty);

  const load = useCallback(() => {
    apiGet<Profile>("/api/profile")
      .then((data) => {
        setProfile(data);
        setSavedSnapshot(data);
        setLoadError(null);
      })
      .catch((err: unknown) => setLoadError(failureReason(err)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(load, [load]);

  function retry() {
    setLoading(true);
    load();
  }

  function updateField<K extends keyof Profile>(key: K, value: Profile[K]) {
    setProfile((p) => ({ ...p, [key]: value }));
  }

  function updateEducation(index: number, patch: Partial<Education>) {
    setProfile((p) => ({
      ...p,
      educations: p.educations.map((edu, i) => (i === index ? { ...edu, ...patch } : edu)),
    }));
  }

  function addEducation() {
    setProfile((p) => ({ ...p, educations: [...p.educations, { ...EMPTY_EDUCATION }] }));
  }

  // Removal is a local edit until "保存", so undo simply puts the entry back where it was.
  function removeEducation(index: number) {
    const removed = profile.educations[index];
    setProfile((p) => ({ ...p, educations: p.educations.filter((_, i) => i !== index) }));
    toast(`已移除「${removed.school || "这条教育经历"}」`, {
      description: "点保存后才会真正删除。",
      action: {
        label: "撤销",
        onClick: () => setProfile((p) => {
          const educations = [...p.educations];
          educations.splice(Math.min(index, educations.length), 0, removed);
          return { ...p, educations };
        }),
      },
    });
  }

  const errors = profileErrors(profile);
  const shownError = (key: BasicKey) => (touched[key] || attempted ? errors[key as "name" | "email"] : undefined);

  async function save() {
    setAttempted(true);
    const problems = Object.keys(errors).length;
    if (problems > 0) {
      toast.error(`没有保存：有 ${problems} 处需要先改`, { description: "标红的输入框下面写了原因。" });
      return;
    }
    setSaving(true);
    try {
      const data = await apiPut<Profile>("/api/profile", profile);
      setProfile(data);
      setSavedSnapshot(data);
      setTouched({});
      setAttempted(false);
      toast.success("个人信息已保存", { description: "下次生成的简历会用新的内容。" });
    } catch (err) {
      toast.error(saveFailureText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-6 px-8 py-10">
          <div>
            <h1 className="font-display text-2xl font-semibold">个人信息</h1>
            <p className="mt-1 text-sm text-muted-foreground">这些内容会原样出现在每一份简历里。</p>
          </div>

          {loading ? (
            <div className="space-y-6" aria-busy="true">
              <Skeleton className="h-56 rounded-xl" />
              <Skeleton className="h-64 rounded-xl" />
            </div>
          ) : loadError !== null ? (
            <Alert variant="destructive">
              <CircleX />
              <AlertTitle>没读到个人信息</AlertTitle>
              <AlertDescription>
                <p>{loadError}。已保存的内容没有受影响。如果刚改过数据库设置，先去「设置」里检查「数据存在哪」。</p>
                <Button type="button" size="sm" variant="outline" className="mt-1" onClick={retry}>再试一次</Button>
              </AlertDescription>
            </Alert>
          ) : (
            <>
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2"><UserRound className="size-4 text-primary" /> 基本信息</CardTitle>
                </CardHeader>
                <CardContent className="grid gap-4 sm:grid-cols-2">
                  {BASICS.map((field) => {
                    const error = shownError(field.key);
                    const id = `profile-${field.key}`;
                    return (
                      <div key={field.key} className="space-y-1.5">
                        <Label htmlFor={id}>{field.label}</Label>
                        <Input
                          id={id}
                          value={profile[field.key]}
                          placeholder={field.placeholder}
                          aria-invalid={error !== undefined}
                          aria-describedby={error ? `${id}-error` : undefined}
                          onBlur={() => setTouched((fields) => ({ ...fields, [field.key]: true }))}
                          onChange={(e) => updateField(field.key, e.target.value)}
                        />
                        {error && <p id={`${id}-error`} className="text-xs text-destructive" role="alert">{error}</p>}
                      </div>
                    );
                  })}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2"><GraduationCap className="size-4 text-primary" /> 教育经历</CardTitle>
                  <CardDescription>简历里按时间从近到远排列。</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  {profile.educations.length === 0 && (
                    <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                      还没有教育经历。大多数简历至少需要一条，点下面的「添加一条」开始填。
                    </div>
                  )}
                  {profile.educations.map((edu, i) => (
                    <div key={edu.id ?? i} className="rounded-lg border p-4">
                      <div className="grid gap-3 sm:grid-cols-6">
                        <EduField className="sm:col-span-3" label="学校" value={edu.school} onChange={(school) => updateEducation(i, { school })} />
                        <EduField className="sm:col-span-1" label="学位" value={edu.degree} onChange={(degree) => updateEducation(i, { degree })} />
                        <EduField className="sm:col-span-2" label="专业" value={edu.major} onChange={(major) => updateEducation(i, { major })} />
                        <EduField className="sm:col-span-2" label="所在地" placeholder="City, State 或 City, Country" value={edu.region} onChange={(region) => updateEducation(i, { region })} />
                        <EduField className="sm:col-span-1" label="开始" placeholder="2022-09" value={edu.startDate} onChange={(startDate) => updateEducation(i, { startDate })} />
                        <EduField className="sm:col-span-1" label="结束" placeholder="2026-06" value={edu.endDate} onChange={(endDate) => updateEducation(i, { endDate })} />
                        <EduField className="sm:col-span-2" label="GPA（可选）" placeholder="3.8/4.0" value={edu.gpa} onChange={(gpa) => updateEducation(i, { gpa })} />
                        <label className="block space-y-1.5 text-sm font-medium sm:col-span-6">
                          <span>相关课程（可选）</span>
                          <Textarea
                            rows={2}
                            className="font-normal"
                            placeholder="Data Structures, Machine Learning, ..."
                            value={edu.relevantCourses}
                            onChange={(e) => updateEducation(i, { relevantCourses: e.target.value })}
                          />
                        </label>
                      </div>
                      <div className="mt-3 flex justify-end">
                        <Button type="button" size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => removeEducation(i)}>
                          <Trash2 /> 移除
                        </Button>
                      </div>
                    </div>
                  ))}
                  <Button type="button" variant="outline" onClick={addEducation}>
                    <Plus /> 添加一条
                  </Button>
                </CardContent>
              </Card>
            </>
          )}

          <SkillsSection />
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-3 border-t bg-card/60 px-8 py-3">
        <span className="ml-auto text-sm text-muted-foreground" aria-live="polite">
          {loading || loadError !== null ? "" : isDirty ? "有未保存的修改" : "所有修改已保存"}
        </span>
        <Button type="button" onClick={save} disabled={saving || !isDirty}>
          {saving && <Loader2 className="animate-spin" />} {saving ? "保存中…" : "保存"}
        </Button>
      </div>
    </div>
  );
}

/** Skills persist immediately on add/delete (like the tag chips in
 * src/app/experience/page.tsx), independent of the Profile page's own
 * save()/isDirty flow for PersonalInfo/Education. */
function SkillsSection() {
  const [skills, setSkills] = useState<Skill[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [nameInput, setNameInput] = useState("");
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    apiGet<Skill[]>("/api/skills")
      .then(setSkills)
      .catch((err: unknown) => setLoadError(failureReason(err)))
      .finally(() => setLoading(false));
  }, []);

  async function create(name: string, category?: string): Promise<Skill> {
    return apiPost<Skill>("/api/skills", category === undefined ? { name } : { name, category });
  }

  async function addSkill(event: FormEvent) {
    event.preventDefault();
    const name = nameInput.trim();
    if (!name) return;
    setAdding(true);
    try {
      // The server answers a name that already exists (in any letter case) with the existing skill.
      const created = await create(name);
      if (skills.some((sk) => sk.id === created.id)) {
        toast.warning(`「${created.name}」已经在列表里了`);
      } else {
        setSkills((s) => (s.some((sk) => sk.id === created.id) ? s : [...s, created]));
        toast.success(`已添加技能「${created.name}」`);
      }
      setNameInput("");
    } catch (err) {
      toast.error(`没加上「${name}」：${failureReason(err)}。可以再试一次。`);
    } finally {
      setAdding(false);
    }
  }

  // Undo re-creates the skill through the same endpoint as "添加"; it comes back with its category and a new id.
  async function restoreSkill(skill: Skill) {
    try {
      const created = await create(skill.name, skill.category);
      setSkills((s) => (s.some((sk) => sk.id === created.id) ? s : [...s, created]));
    } catch (err) {
      toast.error(`没能恢复「${skill.name}」：${failureReason(err)}。可以在下面重新添加。`);
    }
  }

  async function removeSkill(skill: Skill) {
    const previous = skills;
    setSkills((s) => s.filter((sk) => sk.id !== skill.id));
    try {
      await apiDelete(`/api/skills/${skill.id}`);
      toast(`已移除技能「${skill.name}」`, { action: { label: "撤销", onClick: () => restoreSkill(skill) } });
    } catch (err) {
      setSkills(previous);
      toast.error(`没移除「${skill.name}」：${failureReason(err)}。它还在列表里，可以再试一次。`);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Wrench className="size-4 text-primary" /> 技能</CardTitle>
        <CardDescription>
          提炼经历时会自动把用到的技能加进来。生成简历只会用这里有的技能，不会凭空添加。这里的增删会立即保存。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {loading ? (
          <div className="flex flex-wrap gap-2" aria-busy="true">
            <Skeleton className="h-6 w-20 rounded-full" />
            <Skeleton className="h-6 w-16 rounded-full" />
            <Skeleton className="h-6 w-24 rounded-full" />
          </div>
        ) : loadError !== null ? (
          <p className="text-sm text-destructive" role="alert">没读到技能列表：{loadError}。刷新页面可以再试一次。</p>
        ) : (
          <>
            {groupSkills(skills).map(([category, items]) => (
              <div key={category}>
                <div className="mb-2 text-xs font-medium text-muted-foreground">{category}</div>
                <div className="flex flex-wrap gap-2">
                  {items.map((skill) => (
                    <Badge key={skill.id} variant="secondary" className="gap-1 py-1">
                      {skill.name}
                      <button
                        type="button"
                        aria-label={`移除技能 ${skill.name}`}
                        className="rounded-full text-muted-foreground transition-colors hover:text-destructive"
                        onClick={() => removeSkill(skill)}
                      >
                        <X className="size-3" />
                      </button>
                    </Badge>
                  ))}
                </div>
              </div>
            ))}
            {skills.length === 0 && (
              <p className="text-sm text-muted-foreground">还没有技能。提炼一段经历后会自动出现，也可以在下面手动加。</p>
            )}
            <form className="flex max-w-sm gap-2" onSubmit={addSkill}>
              <Input value={nameInput} onChange={(e) => setNameInput(e.target.value)} placeholder="输入技能名，回车添加" aria-label="新技能" />
              <Button type="submit" variant="outline" disabled={adding || nameInput.trim() === ""}>
                <Plus /> 添加
              </Button>
            </form>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function EduField({ label, value, onChange, placeholder, className }: {
  label: string; value: string; onChange: (value: string) => void; placeholder?: string; className?: string;
}) {
  return (
    <label className={`block space-y-1.5 text-sm font-medium ${className ?? ""}`}>
      <span>{label}</span>
      <Input value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} className="font-normal" />
    </label>
  );
}
